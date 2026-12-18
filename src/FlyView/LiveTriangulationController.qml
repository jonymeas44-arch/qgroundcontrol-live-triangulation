pragma Singleton

import QtQuick

import QGroundControl

/// Runs the SignalStudio direction finding / triangulation engine ("DF") off
/// the UI thread.
///
/// The engine is a ~2000 line pure JavaScript solver that needs several
/// seconds for a full 6000 record session.  It therefore lives in a
/// WorkerScript (LiveTriangulationWorker.js, shipped as a QML resource) and
/// this singleton is the only thing the rest of the UI talks to:
///
///     LiveTriangulationController.locate(csvText)   // start a solve
///     LiveTriangulationController.result            // packed result for the map
///     LiveTriangulationController.fullResult        // every point, for export
///
/// The packed result is trimmed for rendering (points downsampled, per source
/// heat maps and contours dropped) while fullResult keeps everything the
/// engine produced, so exporting never loses data.
QtObject {
    id: root

    // ---------------------------------------------------------------------
    // Solver parameters - same names and defaults as SignalStudio's
    // DEFAULT_PARAMS (assets/web/index.html) so behaviour matches the app.
    // ---------------------------------------------------------------------
    property var params: ({
        maxSources:      4,
        minInliers:      5,
        rangeKm:         10,
        calibrate:       false,
        manualOffsetDeg: null,
        maxOffsetDeg:    10,
        confMin:         0,
        powerMin:        -200,
        mergeKm:         1,
        mode:            "original",
        conv:            "mirror"
    })

    /// Maximum number of track points sent to the map.  The engine always
    /// reports the full count in n_points; this only thins what is drawn.
    property int maxPoints: 800

    // ---------------------------------------------------------------------
    // Map display settings - shared by the settings panel and the map items
    // so the two never have to be wired together by hand.
    // ---------------------------------------------------------------------
    property real accuracyMeters: 30
    property bool showPath:   true
    property bool showRays:   false
    property bool show10k:    true
    property bool showPred:   true
    property bool showLabels: true
    property bool autoFit:    true

    // ---------------------------------------------------------------------
    // State
    // ---------------------------------------------------------------------
    property bool   busy:       false
    property string errorText:  ""
    property var    result:     null      ///< packed result for rendering
    property int    resultRev:  0         ///< bumped on every new result
    property var    fullResult: null      ///< last result with every point
    property int    fullResultRev: 0

    /// Emitted when a solve finished.  result is the packed result.
    signal computed(var result)
    /// Emitted when the full point set is available.
    signal fullComputed(var result)
    /// Emitted when a solve failed.  text is the error message.
    signal failed(string text)

    property int  _nextId:      1
    property int  _locateId:    -1
    property int  _fullId:      -1
    property bool _fullPending: false

    property WorkerScript _worker: WorkerScript {
        source: "qrc:/qml/QGroundControl/FlyView/LiveTriangulationWorker.js"

        onMessage: (message) => root._handleMessage(message)
    }

    // ---------------------------------------------------------------------
    // API
    // ---------------------------------------------------------------------

    /// Run the solver on the given CSV text.  Returns false when a solve is
    /// already running or there is nothing to solve.
    function locate(csvText) {
        if (root.busy) {
            return false
        }
        if (!csvText || csvText.length === 0) {
            root._fail(qsTr("لا توجد بيانات مسجلة"))
            return false
        }

        root.busy = true
        root.errorText = ""
        root._locateId = root._nextId++
        root._worker.sendMessage({
            op:        "locate",
            id:        root._locateId,
            text:      csvText,
            opts:      root.params,
            maxPoints: root.maxPoints
        })
        return true
    }

    /// Ask for the last result with every point.  The answer arrives through
    /// fullResult / fullComputed.
    function requestFull() {
        if (root._fullId !== -1) {
            return
        }
        if (root._locateId !== -1) {
            // A solve is in flight; ask again as soon as it lands
            root._fullPending = true
            return
        }
        root._fullId = root._nextId++
        root._worker.sendMessage({ op: "full", id: root._fullId })
    }

    /// Drop the current result (the worker forgets it too).
    function clear() {
        root.result = null
        root.fullResult = null
        root.errorText = ""
        root.busy = false
        root._locateId = -1
        root._fullId = -1
        root._fullPending = false
        root.resultRev++
        root._worker.sendMessage({ op: "clear", id: root._nextId++ })
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    function _handleMessage(message) {
        if (!message) {
            return
        }

        if (message.id === root._fullId) {
            root._fullId = -1
            if (message.ok && message.result) {
                root.fullResult = message.result
                root.fullResultRev++
                root.fullComputed(root.fullResult)
            } else {
                root._fail(message.error)
            }
            return
        }

        if (message.id === root._locateId) {
            root._locateId = -1
            root.busy = false
            if (message.ok) {
                root.result = message.result
                root.resultRev++
                root.computed(root.result)
            } else {
                root._fail(message.error)
            }
            if (root._fullPending) {
                root._fullPending = false
                root.requestFull()
            }
        }
    }

    function _fail(text) {
        root.busy = false
        root.errorText = text ? String(text) : qsTr("فشل التثليث")
        root.failed(root.errorText)
    }
}
