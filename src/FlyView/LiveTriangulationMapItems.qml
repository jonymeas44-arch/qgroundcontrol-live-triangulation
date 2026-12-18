import QtQuick
import QtPositioning

import QGroundControl
import QGroundControl.Controls
import QGroundControl.GeoMap

/// Draws a live triangulation result on the Fly View GeoMap.
///
/// This is the QGroundControl counterpart of SignalStudio's
/// renderResultOnMap() (assets/web/index.html): the recorded track, the
/// located sources with their r50/r95 uncertainty circles, the 1 km search
/// ring with the five prediction points, the 10 km bearing rays and the last
/// recorded position.
///
/// It must be a child of the GeoMap: GeoMapItem positions itself in the map's
/// own coordinate space, so the containing item has to sit at 0,0 untransformed.
/// The container is deliberately zero sized and visible - a hidden parent would
/// hide every map item below it.
Item {
    id: root

    property var scene
    property var surfaceModel

    /// Packed result from LiveTriangulationController.result
    property var result: null

    /// Map to fit the view to when a new result arrives (GeoMapView / FlyViewGeoMap)
    property var mapView: null
    property bool autoFit: true

    // Display toggles, mirroring SignalStudio's DEFAULT_SETTINGS
    property bool showPath: true
    property bool showRays: false
    property bool showPred: true
    property bool show10k: true
    property bool showLabels: true

    /// Radius of the accuracy circle drawn at the last recorded position
    property real accuracyMeters: 30

    /// How many of the most recent records get a bearing ray
    property int maxRays: 40

    /// Index of the source the user picked (highlighted), -1 for none
    property int selectedSource: -1

    signal sourceClicked(int index, var source)

    width: 0
    height: 0

    // ---------------------------------------------------------------------
    // Derived data
    // ---------------------------------------------------------------------

    readonly property var sources: (result && result.sources) ? result.sources : []
    readonly property var points:  (result && result.points)  ? result.points  : []

    /// Range of the bearing rays in metres
    readonly property real rangeMeters: {
        const km = (result && result.params && result.params.rangeKm) ? result.params.rangeKm : 10
        return km * 1000
    }

    /// Track as QGeoCoordinate list
    readonly property var pathCoordinates: {
        const out = []
        for (let i = 0; i < points.length; i++) {
            out.push(QtPositioning.coordinate(points[i][0], points[i][1]))
        }
        return out
    }

    readonly property var startCoordinate: points.length ? QtPositioning.coordinate(points[0][0], points[0][1]) : QtPositioning.coordinate()
    readonly property var endCoordinate: points.length ? QtPositioning.coordinate(points[points.length - 1][0], points[points.length - 1][1]) : QtPositioning.coordinate()

    /// Bearing rays from the most recent records
    readonly property var rayLines: {
        const out = []
        if (!showRays || points.length === 0) {
            return out
        }
        const from = Math.max(0, points.length - maxRays)
        for (let i = from; i < points.length; i++) {
            const p = points[i]
            const end = _destPoint(p[0], p[1], p[2], rangeMeters)
            out.push({
                a: QtPositioning.coordinate(p[0], p[1]),
                b: end,
                isLast: i === points.length - 1
            })
        }
        return out
    }

    // ---------------------------------------------------------------------
    // Geometry helpers (same spherical formulas as DF.destPoint)
    // ---------------------------------------------------------------------

    function _destPoint(lat, lon, bearingDeg, distanceMeters) {
        const R = 6371008.8
        const brg = bearingDeg * Math.PI / 180
        const phi1 = lat * Math.PI / 180
        const lam1 = lon * Math.PI / 180
        const dr = distanceMeters / R
        const phi2 = Math.asin(Math.sin(phi1) * Math.cos(dr) + Math.cos(phi1) * Math.sin(dr) * Math.cos(brg))
        const lam2 = lam1 + Math.atan2(Math.sin(brg) * Math.sin(dr) * Math.cos(phi1),
                                       Math.cos(dr) - Math.sin(phi1) * Math.sin(phi2))
        return QtPositioning.coordinate(phi2 * 180 / Math.PI, lam2 * 180 / Math.PI)
    }

    function _coord(lat, lon) {
        return QtPositioning.coordinate(lat, lon)
    }

    /// Fits the map to everything the result contains.
    function fitToResult() {
        if (!mapView || points.length === 0 && sources.length === 0) {
            return
        }
        const coords = []
        for (let i = 0; i < points.length; i++) {
            coords.push(QtPositioning.coordinate(points[i][0], points[i][1]))
        }
        for (let s = 0; s < sources.length; s++) {
            coords.push(QtPositioning.coordinate(sources[s].lat, sources[s].lon))
        }
        if (coords.length === 0) {
            return
        }
        const region = QtPositioning.rectangle(coords)
        if (region && region.isValid) {
            mapView.fitToRegion(region)
        }
    }

    onResultChanged: {
        root.selectedSource = -1
        if (root.autoFit && root.result) {
            // The viewport is not laid out yet on the very first result
            Qt.callLater(root.fitToResult)
        }
    }

    // ---------------------------------------------------------------------
    // Track
    // ---------------------------------------------------------------------

    GeoMapPolyline {
        visible: root.showPath && root.pathCoordinates.length > 1
        scene: root.scene
        surfaceModel: root.surfaceModel
        coordinates: root.pathCoordinates
        strokeColor: "#38bdf8"
        strokeWidth: 2.5
    }

    GeoMapPin {
        visible: root.showPath && root.startCoordinate.isValid
        scene: root.scene
        surfaceModel: root.surfaceModel
        coordinate: root.startCoordinate
        color: "#22c55e"
        width: ScreenTools.defaultFontPixelHeight * 1.1
    }

    GeoMapPin {
        visible: root.showPath && root.endCoordinate.isValid
        scene: root.scene
        surfaceModel: root.surfaceModel
        coordinate: root.endCoordinate
        color: "#38bdf8"
        width: ScreenTools.defaultFontPixelHeight * 1.1
    }

    // ---------------------------------------------------------------------
    // Accuracy circle at the last recorded position
    // ---------------------------------------------------------------------

    GeoMapCircle {
        visible: root.showPath && root.endCoordinate.isValid && root.accuracyMeters > 0
        scene: root.scene
        surfaceModel: root.surfaceModel
        center: root.endCoordinate
        radiusMeters: root.accuracyMeters
        strokeColor: "#00b7ff"
        strokeWidth: 1.5
        fillColor: Qt.rgba(0, 0.72, 1, 0.10)
    }

    // ---------------------------------------------------------------------
    // Bearing rays
    // ---------------------------------------------------------------------

    Repeater {
        model: root.rayLines

        GeoMapPolyline {
            required property var modelData

            scene: root.scene
            surfaceModel: root.surfaceModel
            coordinates: [modelData.a, modelData.b]
            strokeColor: modelData.isLast ? "#ff3b30" : "#ffb020"
            strokeWidth: modelData.isLast ? 3 : 1
            opacity: modelData.isLast ? 0.95 : 0.55
        }
    }

    // ---------------------------------------------------------------------
    // Located sources
    // ---------------------------------------------------------------------

    Repeater {
        model: root.sources

        Item {
            id: sourceGroup

            required property var modelData
            required property int index

            readonly property bool isBest: index === 0
            readonly property bool isSelected: index === root.selectedSource
            readonly property var center: QtPositioning.coordinate(modelData.lat, modelData.lon)

            // r95 uncertainty circle
            GeoMapCircle {
                visible: sourceGroup.modelData.r95 > 0
                scene: root.scene
                surfaceModel: root.surfaceModel
                center: sourceGroup.center
                radiusMeters: sourceGroup.modelData.r95
                strokeColor: "#ff2d92"
                strokeWidth: sourceGroup.isSelected ? 3 : 2
                fillColor: Qt.rgba(1, 0.18, 0.57, 0.12)
            }

            // r50 uncertainty circle
            GeoMapCircle {
                visible: sourceGroup.modelData.r50 > 0
                scene: root.scene
                surfaceModel: root.surfaceModel
                center: sourceGroup.center
                radiusMeters: sourceGroup.modelData.r50
                strokeColor: "#ff8ac2"
                strokeWidth: 1
                fillColor: "transparent"
            }

            // 1 km search ring around the primary source
            GeoMapCircle {
                visible: root.show10k && sourceGroup.isBest
                scene: root.scene
                surfaceModel: root.surfaceModel
                center: sourceGroup.center
                radiusMeters: 1000
                strokeColor: "#ffd166"
                strokeWidth: 1
                fillColor: "transparent"
            }

            // Prediction points inside the 1 km ring
            Repeater {
                model: root.showPred ? (sourceGroup.modelData.pred || []) : []

                GeoMapPin {
                    required property var modelData

                    scene: root.scene
                    surfaceModel: root.surfaceModel
                    coordinate: QtPositioning.coordinate(modelData.lat, modelData.lon)
                    color: "#ffd166"
                    width: ScreenTools.defaultFontPixelHeight * 0.75
                }
            }

            // The source itself
            GeoMapPin {
                scene: root.scene
                surfaceModel: root.surfaceModel
                coordinate: sourceGroup.center
                color: sourceGroup.isSelected ? "#ffffff" : (sourceGroup.isBest ? "#ff3b30" : "#f97316")
                label: root.showLabels ? (sourceGroup.isBest ? "★" : String(sourceGroup.index + 1)) : ""
                width: ScreenTools.defaultFontPixelHeight * (sourceGroup.isBest ? 1.9 : 1.5)
                pickable: true

                onClicked: {
                    root.selectedSource = sourceGroup.index
                    root.sourceClicked(sourceGroup.index, sourceGroup.modelData)
                }
            }
        }
    }
}
