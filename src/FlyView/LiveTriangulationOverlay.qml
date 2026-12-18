import QtQuick
import QtQuick.Layouts

import QGroundControl
import QGroundControl.Controls
import QGroundControl.FlyView

import "LiveTriangulationExport.js" as Export

/// Fly View overlay for the live triangulation feature.
///
/// Adds one small floating button to the map.  Tapping it opens the settings
/// panel; nothing else on the Fly View changes, and the panel is not modal so
/// the map, the vehicle and the flight controls stay usable while it is open.
///
/// Responsibilities:
///   * start/stop the live capture (LiveTriangulation singleton)
///   * push the vehicle position/heading into the capture
///   * re-run the solver when new records arrive (debounced)
///   * save the captured CSV and the triangulation results
///   * remember the settings between runs
Item {
    id: root

    anchors.fill: parent
    z: QGroundControl.zOrderWidgets

    QGCPalette { id: qgcPal }

    /// Active vehicle, set by the Fly View
    property var vehicle: null
    /// Distance from the top of the overlay to the button, keeps it clear of the tool strip
    property real topInset: 0

    property bool panelVisible: false

    property bool   _solvePending:   false
    property bool   _exportWaiting:  false
    property string _saveKind:       ""

    readonly property var _appSettings: QGroundControl.settingsManager.appSettings

    // ---------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------

    function _stamp() {
        const d = new Date()
        function p(n) { return (n < 10 ? "0" : "") + n }
        return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate())
                + "_" + p(d.getHours()) + "-" + p(d.getMinutes()) + "-" + p(d.getSeconds())
    }

    function _solve() {
        if (LiveTriangulation.count < 2) {
            return
        }
        if (LiveTriangulationController.busy) {
            root._solvePending = true
            return
        }
        LiveTriangulationController.locate(LiveTriangulation.csvText())
    }

    function _pushPose() {
        const v = root.vehicle
        if (!v) {
            LiveTriangulation.setVehiclePose(0, 0, 0, false)
            return
        }
        const c = v.coordinate
        const valid = !!c && c.isValid && (c.latitude !== 0 || c.longitude !== 0)
        let heading = 0
        if (v.vehicle && v.vehicle.heading) {
            heading = v.vehicle.heading.rawValue
        }
        LiveTriangulation.setVehiclePose(valid ? c.latitude : 0, valid ? c.longitude : 0, heading, valid)
    }

    function _beginExport(kind) {
        root._saveKind = kind
        if (kind === "live") {
            // The captured records live in the C++ store, no solver result needed
            saveDialog.openForSave()
            return
        }
        if (LiveTriangulationController.busy) {
            QGroundControl.showMessageDialog(root, qsTr("التثليث المباشر"), qsTr("انتظر انتهاء الحل الحالي."))
            return
        }
        root._exportWaiting = true
        LiveTriangulationController.requestFull()
    }

    function _doSave(file) {
        const res = LiveTriangulationController.fullResult
        let text = ""
        switch (root._saveKind) {
        case "live":
            text = LiveTriangulation.csvText()
            break
        case "results":
            text = Export.resultsCsv(res)
            break
        case "geojson":
            text = Export.resultsGeoJson(res)
            break
        case "report":
            text = Export.htmlReport(res, { title: qsTr("تقرير التثليث المباشر"), source: "QGroundControl" })
            break
        }

        if (!text) {
            QGroundControl.showMessageDialog(root, qsTr("التثليث المباشر"), qsTr("لا يوجد ما يمكن حفظه."))
            return
        }

        if (LiveTriangulation.writeTextFile(file, text)) {
            QGroundControl.showMessageDialog(root, qsTr("التثليث المباشر"), qsTr("تم الحفظ في:\n%1").arg(file))
        } else {
            QGroundControl.showMessageDialog(root, qsTr("التثليث المباشر"), qsTr("فشل الحفظ في:\n%1").arg(file))
        }
    }

    // ---------------------------------------------------------------------
    // Settings persistence
    // ---------------------------------------------------------------------

    function _saveSettings() {
        QGroundControl.saveGlobalSetting("liveTri.url", LiveTriangulation.url)
        QGroundControl.saveGlobalSetting("liveTri.intervalMs", String(LiveTriangulation.intervalMs))
        QGroundControl.saveGlobalSetting("liveTri.threshold", String(LiveTriangulation.threshold))
        QGroundControl.saveGlobalSetting("liveTri.positionMode", LiveTriangulation.positionMode)
        QGroundControl.saveGlobalSetting("liveTri.manualLat", String(LiveTriangulation.manualLat))
        QGroundControl.saveGlobalSetting("liveTri.manualLon", String(LiveTriangulation.manualLon))
        QGroundControl.saveGlobalSetting("liveTri.headingSource", LiveTriangulation.headingSource)
        QGroundControl.saveGlobalSetting("liveTri.manualHeading", String(LiveTriangulation.manualHeading))
        QGroundControl.saveGlobalSetting("liveTri.audioEnabled", LiveTriangulation.audioEnabled ? "1" : "0")

        const p = LiveTriangulationController.params
        QGroundControl.saveGlobalSetting("liveTri.maxSources", String(p.maxSources))
        QGroundControl.saveGlobalSetting("liveTri.minInliers", String(p.minInliers))
        QGroundControl.saveGlobalSetting("liveTri.rangeKm", String(p.rangeKm))
        QGroundControl.saveGlobalSetting("liveTri.calibrate", p.calibrate ? "1" : "0")

        QGroundControl.saveGlobalSetting("liveTri.maxPoints", String(LiveTriangulationController.maxPoints))
        QGroundControl.saveGlobalSetting("liveTri.accuracyMeters", String(LiveTriangulationController.accuracyMeters))
        QGroundControl.saveGlobalSetting("liveTri.showPath", LiveTriangulationController.showPath ? "1" : "0")
        QGroundControl.saveGlobalSetting("liveTri.showRays", LiveTriangulationController.showRays ? "1" : "0")
        QGroundControl.saveGlobalSetting("liveTri.show10k", LiveTriangulationController.show10k ? "1" : "0")
        QGroundControl.saveGlobalSetting("liveTri.showPred", LiveTriangulationController.showPred ? "1" : "0")
        QGroundControl.saveGlobalSetting("liveTri.showLabels", LiveTriangulationController.showLabels ? "1" : "0")
        QGroundControl.saveGlobalSetting("liveTri.autoFit", LiveTriangulationController.autoFit ? "1" : "0")
    }

    function _loadSettings() {
        LiveTriangulation.url = QGroundControl.loadGlobalSetting("liveTri.url", LiveTriangulation.url)
        LiveTriangulation.intervalMs = parseInt(QGroundControl.loadGlobalSetting("liveTri.intervalMs",
                                              String(LiveTriangulation.intervalMs))) || 1000
        LiveTriangulation.threshold = parseFloat(QGroundControl.loadGlobalSetting("liveTri.threshold", "0")) || 0
        LiveTriangulation.positionMode = QGroundControl.loadGlobalSetting("liveTri.positionMode", "vehicle")
        LiveTriangulation.manualLat = parseFloat(QGroundControl.loadGlobalSetting("liveTri.manualLat", "0")) || 0
        LiveTriangulation.manualLon = parseFloat(QGroundControl.loadGlobalSetting("liveTri.manualLon", "0")) || 0
        LiveTriangulation.headingSource = QGroundControl.loadGlobalSetting("liveTri.headingSource", "station")
        LiveTriangulation.manualHeading = parseFloat(QGroundControl.loadGlobalSetting("liveTri.manualHeading", "0")) || 0
        LiveTriangulation.audioEnabled = QGroundControl.loadGlobalSetting("liveTri.audioEnabled", "1") === "1"

        const p = Object.assign({}, LiveTriangulationController.params)
        p.maxSources = parseInt(QGroundControl.loadGlobalSetting("liveTri.maxSources", "4")) || 4
        p.minInliers = parseInt(QGroundControl.loadGlobalSetting("liveTri.minInliers", "5")) || 5
        p.rangeKm = parseFloat(QGroundControl.loadGlobalSetting("liveTri.rangeKm", "10")) || 10
        p.calibrate = QGroundControl.loadGlobalSetting("liveTri.calibrate", "0") === "1"
        LiveTriangulationController.params = p

        LiveTriangulationController.maxPoints = parseInt(QGroundControl.loadGlobalSetting("liveTri.maxPoints", "800")) || 800
        LiveTriangulationController.accuracyMeters = parseFloat(QGroundControl.loadGlobalSetting("liveTri.accuracyMeters", "30")) || 30
        LiveTriangulationController.showPath = QGroundControl.loadGlobalSetting("liveTri.showPath", "1") === "1"
        LiveTriangulationController.showRays = QGroundControl.loadGlobalSetting("liveTri.showRays", "0") === "1"
        LiveTriangulationController.show10k = QGroundControl.loadGlobalSetting("liveTri.show10k", "1") === "1"
        LiveTriangulationController.showPred = QGroundControl.loadGlobalSetting("liveTri.showPred", "1") === "1"
        LiveTriangulationController.showLabels = QGroundControl.loadGlobalSetting("liveTri.showLabels", "1") === "1"
        LiveTriangulationController.autoFit = QGroundControl.loadGlobalSetting("liveTri.autoFit", "1") === "1"
    }

    Component.onCompleted: root._loadSettings()

    // ---------------------------------------------------------------------
    // Button
    // ---------------------------------------------------------------------

    QGCButton {
        id: liveButton

        anchors.left: parent.left
        anchors.top: parent.top
        anchors.topMargin: root.topInset

        text: LiveTriangulation.running ? qsTr("■ مباشر") : qsTr("▶ مباشر")
        primary: LiveTriangulation.running
        onClicked: root.panelVisible = !root.panelVisible
    }

    // ---------------------------------------------------------------------
    // Panel
    // ---------------------------------------------------------------------

    Rectangle {
        id: panelFrame

        visible: root.panelVisible

        anchors.left: parent.left
        anchors.top: liveButton.bottom
        anchors.topMargin: ScreenTools.defaultFontPixelWidth * 0.5

        width: Math.min(ScreenTools.defaultFontPixelWidth * 34,
                        Math.max(ScreenTools.defaultFontPixelWidth * 20, root.width - ScreenTools.defaultFontPixelWidth * 2))
        // Never collapse to nothing while the layout is still being measured,
        // and never grow past the bottom of the screen.
        readonly property real _maxHeight: Math.max(ScreenTools.defaultFontPixelHeight * 8,
                                                    root.height - root.topInset - liveButton.height - ScreenTools.defaultFontPixelHeight * 2)
        height: Math.min(Math.max(panelFlick.contentHeight + ScreenTools.defaultFontPixelHeight,
                                  ScreenTools.defaultFontPixelHeight * 8),
                         _maxHeight)

        color: qgcPal.window
        radius: ScreenTools.defaultBorderRadius
        border.color: qgcPal.windowShade
        border.width: 1

        QGCFlickable {
            id: panelFlick

            anchors.fill: parent
            anchors.margins: ScreenTools.defaultFontPixelHeight * 0.5
            contentWidth: width
            contentHeight: panel.implicitHeight

            LiveTriangulationPanel {
                id: panel
                width: panelFlick.width

                onCloseClicked: root.panelVisible = false

                onStartStopClicked: {
                    if (LiveTriangulation.running) {
                        LiveTriangulation.stop()
                    } else {
                        LiveTriangulation.start()
                        solveTimer.restart()
                    }
                }

                onSolveClicked: root._solve()

                onClearClicked: {
                    LiveTriangulation.clear()
                    LiveTriangulationController.clear()
                }

                onSaveLiveCsvClicked: root._beginExport("live")
                onSaveResultsCsvClicked: root._beginExport("results")
                onSaveGeoJsonClicked: root._beginExport("geojson")
                onSaveReportClicked: root._beginExport("report")
            }
        }
    }

    // ---------------------------------------------------------------------
    // Live capture -> solver
    // ---------------------------------------------------------------------

    Timer {
        id: solveTimer
        interval: 1500
        repeat: false
        onTriggered: root._solve()
    }

    Connections {
        target: LiveTriangulation

        function onRevChanged() {
            if (LiveTriangulation.running) {
                solveTimer.restart()
            }
        }
    }

    Connections {
        target: LiveTriangulationController

        function onBusyChanged() {
            if (!LiveTriangulationController.busy && root._solvePending) {
                root._solvePending = false
                solveTimer.restart()
            }
        }

        function onFullComputed(result) {
            if (root._exportWaiting) {
                root._exportWaiting = false
                saveDialog.openForSave()
            }
        }

        function onFailed(text) {
            // Nothing to export - do not leave the save dialog armed
            root._exportWaiting = false
        }
    }

    // ---------------------------------------------------------------------
    // Vehicle pose -> capture
    // ---------------------------------------------------------------------

    Timer {
        interval: 1000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: root._pushPose()
    }

    // ---------------------------------------------------------------------
    // Settings persistence (debounced)
    // ---------------------------------------------------------------------

    Timer {
        id: saveSettingsTimer
        interval: 800
        repeat: false
        onTriggered: root._saveSettings()
    }

    Connections {
        target: LiveTriangulation

        function onUrlChanged()             { saveSettingsTimer.restart() }
        function onIntervalMsChanged()      { saveSettingsTimer.restart() }
        function onThresholdChanged()       { saveSettingsTimer.restart() }
        function onPositionModeChanged()    { saveSettingsTimer.restart() }
        function onManualLatChanged()       { saveSettingsTimer.restart() }
        function onManualLonChanged()       { saveSettingsTimer.restart() }
        function onHeadingSourceChanged()   { saveSettingsTimer.restart() }
        function onManualHeadingChanged()   { saveSettingsTimer.restart() }
    }

    Connections {
        target: LiveTriangulationController

        function onParamsChanged()          { saveSettingsTimer.restart() }
        function onMaxPointsChanged()       { saveSettingsTimer.restart() }
        function onAccuracyMetersChanged()  { saveSettingsTimer.restart() }
        function onShowPathChanged()        { saveSettingsTimer.restart() }
        function onShowRaysChanged()        { saveSettingsTimer.restart() }
        function onShow10kChanged()         { saveSettingsTimer.restart() }
        function onShowPredChanged()        { saveSettingsTimer.restart() }
        function onShowLabelsChanged()      { saveSettingsTimer.restart() }
        function onAutoFitChanged()         { saveSettingsTimer.restart() }
    }

    // ---------------------------------------------------------------------
    // Save dialog
    // ---------------------------------------------------------------------

    readonly property string _saveSuffix: {
        switch (root._saveKind) {
        case "geojson": return "geojson"
        case "report":  return "html"
        }
        return "csv"
    }

    readonly property var _saveFilters: {
        switch (root._saveKind) {
        case "geojson": return ["*.geojson"]
        case "report":  return ["*.html"]
        }
        return ["*.csv"]
    }

    QGCFileDialog {
        id: saveDialog

        title: qsTr("حفظ ملف التثليث")
        folder: root._appSettings.savePath
        defaultSuffix: root._saveSuffix
        nameFilters: root._saveFilters

        onAcceptedForSave: (file) => root._doSave(file)
    }
}
