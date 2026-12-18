import QtQuick
import QtQuick.Layouts

import QGroundControl
import QGroundControl.Controls
import QGroundControl.FlyView

/// Settings, live status and export buttons for the live triangulation
/// feature.  Laid out as a scrollable column so it fits on a phone in
/// landscape as well as on a desktop window.
///
/// Capture settings bind to the LiveTriangulation C++ singleton (which owns
/// the HTTP poll and the CSV store), solver and display settings bind to the
/// LiveTriangulationController singleton (which owns the WorkerScript solver
/// and is read by the map items).
ColumnLayout {
    id: root

    spacing: ScreenTools.defaultFontPixelHeight * 0.4

    QGCPalette { id: qgcPal }

    signal closeClicked()
    signal startStopClicked()
    signal solveClicked()
    signal clearClicked()
    signal saveLiveCsvClicked()
    signal saveResultsCsvClicked()
    signal saveGeoJsonClicked()
    signal saveReportClicked()

    readonly property var  _last:   LiveTriangulation.last
    readonly property var  _result: LiveTriangulationController.result
    readonly property var  _params: LiveTriangulationController.params

    /// Writes one solver parameter, replacing the params object so that
    /// bindings on it re-evaluate.
    function setParam(key, value) {
        const p = Object.assign({}, LiveTriangulationController.params)
        p[key] = value
        LiveTriangulationController.params = p
    }

    // ---------------------------------------------------------------------
    // Header
    // ---------------------------------------------------------------------

    RowLayout {
        Layout.fillWidth: true
        spacing: ScreenTools.defaultFontPixelWidth

        QGCLabel {
            Layout.fillWidth: true
            text: qsTr("التثليث المباشر")
            font.bold: true
            font.pointSize: ScreenTools.mediumFontPointSize
        }

        QGCButton {
            text: qsTr("إغلاق")
            small: true
            onClicked: root.closeClicked()
        }
    }

    // ---------------------------------------------------------------------
    // Live status
    // ---------------------------------------------------------------------

    Rectangle {
        Layout.fillWidth: true
        implicitHeight: statusColumn.implicitHeight + ScreenTools.defaultFontPixelHeight * 0.6
        color: qgcPal.windowShade
        radius: ScreenTools.defaultBorderRadius

        ColumnLayout {
            id: statusColumn
            anchors.fill: parent
            anchors.margins: ScreenTools.defaultFontPixelHeight * 0.3
            spacing: ScreenTools.defaultFontPixelHeight * 0.2

            RowLayout {
                Layout.fillWidth: true
                spacing: ScreenTools.defaultFontPixelWidth

                Rectangle {
                    width: ScreenTools.defaultFontPixelHeight * 0.55
                    height: width
                    radius: width / 2
                    color: LiveTriangulation.running ? "#22c55e" : qgcPal.textSecondary
                }

                QGCLabel {
                    Layout.fillWidth: true
                    text: LiveTriangulation.status.length ? LiveTriangulation.status : qsTr("متوقف")
                    elide: Text.ElideRight
                }

                QGCLabel {
                    text: qsTr("%1 سجل").arg(LiveTriangulation.count)
                    color: qgcPal.textSecondary
                }
            }

            QGCLabel {
                Layout.fillWidth: true
                visible: root._last && root._last.freq !== undefined
                text: root._last && root._last.freq !== undefined
                      ? qsTr("آخر قراءة: تردد %1 · قدرة %2 · ثقة %3 · اتجاه %4°")
                            .arg(root._last.freq).arg(root._last.power).arg(root._last.conf).arg(root._last.doa)
                      : ""
                font.pointSize: ScreenTools.smallFontPointSize
                color: qgcPal.textSecondary
                elide: Text.ElideRight
            }
        }
    }

    // ---------------------------------------------------------------------
    // Actions - kept directly under the status so that they are visible
    // without scrolling, which matters on a phone in landscape.
    // ---------------------------------------------------------------------

    RowLayout {
        Layout.fillWidth: true
        spacing: ScreenTools.defaultFontPixelWidth

        QGCButton {
            Layout.fillWidth: true
            text: LiveTriangulation.running ? qsTr("■ إيقاف") : qsTr("▶ بدء")
            primary: !LiveTriangulation.running
            onClicked: root.startStopClicked()
        }

        QGCButton {
            Layout.fillWidth: true
            text: qsTr("اختبار الاتصال")
            onClicked: LiveTriangulation.testConnection()
        }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: ScreenTools.defaultFontPixelWidth

        QGCButton {
            Layout.fillWidth: true
            text: qsTr("حلّ الآن")
            enabled: !LiveTriangulationController.busy && LiveTriangulation.count > 0
            onClicked: root.solveClicked()
        }

        QGCButton {
            Layout.fillWidth: true
            text: qsTr("مسح")
            onClicked: root.clearClicked()
        }
    }

    // ---------------------------------------------------------------------
    // Diagnostics - why nothing is arriving
    // ---------------------------------------------------------------------

    Rectangle {
        Layout.fillWidth: true
        visible: LiveTriangulation.lastError.length > 0 || LiveTriangulation.lastBytes > 0
        implicitHeight: diagColumn.implicitHeight + ScreenTools.defaultFontPixelHeight * 0.6
        color: qgcPal.windowShade
        radius: ScreenTools.defaultBorderRadius

        ColumnLayout {
            id: diagColumn
            anchors.fill: parent
            anchors.margins: ScreenTools.defaultFontPixelHeight * 0.3
            spacing: ScreenTools.defaultFontPixelHeight * 0.2

            QGCLabel {
                Layout.fillWidth: true
                visible: LiveTriangulation.lastError.length > 0
                text: qsTr("الخطأ: %1").arg(LiveTriangulation.lastError)
                color: "#ff6b6b"
                wrapMode: Text.WordWrap
                font.pointSize: ScreenTools.smallFontPointSize
            }

            QGCLabel {
                Layout.fillWidth: true
                visible: LiveTriangulation.lastBytes > 0
                text: qsTr("حجم الرد: %1 بايت").arg(LiveTriangulation.lastBytes)
                color: qgcPal.textSecondary
                font.pointSize: ScreenTools.smallFontPointSize
            }

            QGCLabel {
                Layout.fillWidth: true
                visible: LiveTriangulation.lastPreview.length > 0
                text: qsTr("بداية الرد: %1").arg(LiveTriangulation.lastPreview)
                color: qgcPal.textSecondary
                wrapMode: Text.WrapAnywhere
                maximumLineCount: 4
                elide: Text.ElideRight
                font.pointSize: ScreenTools.smallFontPointSize
            }
        }
    }

    // ---------------------------------------------------------------------
    // Capture settings
    // ---------------------------------------------------------------------

    QGCLabel { text: qsTr("إعدادات الاستقبال"); font.bold: true }

    QGCCheckBox {
        Layout.fillWidth: true
        text: qsTr("تنبيه صوتي عند وصول بيانات جديدة")
        checked: LiveTriangulation.audioEnabled
        onClicked: LiveTriangulation.audioEnabled = checked
    }

    GridLayout {
        Layout.fillWidth: true
        columns: 2
        columnSpacing: ScreenTools.defaultFontPixelWidth
        rowSpacing: ScreenTools.defaultFontPixelHeight * 0.3

        QGCLabel { text: qsTr("العنوان") }

        QGCTextField {
            Layout.fillWidth: true
            text: LiveTriangulation.url
            placeholderText: "http://192.168.50.5:8081/DOA_value.html"
            // Apply while typing: on Android the soft keyboard's "done" key
            // does not always emit editingFinished, and the typed address
            // would then be ignored in favour of the default one.
            onTextEdited: LiveTriangulation.url = text
            onEditingFinished: LiveTriangulation.url = text
        }

        QGCLabel { text: qsTr("الفترة (مللي ثانية)") }

        QGCTextField {
            Layout.fillWidth: true
            text: String(LiveTriangulation.intervalMs)
            numericValuesOnly: true
            onEditingFinished: LiveTriangulation.intervalMs = Math.max(250, Math.min(60000, parseInt(text) || 1000))
        }

        QGCLabel { text: qsTr("حد القدرة") }

        QGCTextField {
            Layout.fillWidth: true
            text: String(LiveTriangulation.threshold)
            numericValuesOnly: true
            onEditingFinished: LiveTriangulation.threshold = parseFloat(text) || 0
        }

        QGCLabel { text: qsTr("مصدر الموقع") }

        QGCComboBox {
            Layout.fillWidth: true
            model: [qsTr("المركبة"), qsTr("يدوي")]
            currentIndex: LiveTriangulation.positionMode === "manual" ? 1 : 0
            onActivated: (index) => LiveTriangulation.positionMode = (index === 1 ? "manual" : "vehicle")
        }

        QGCLabel {
            visible: LiveTriangulation.positionMode === "manual"
            text: qsTr("خط العرض")
        }

        QGCTextField {
            visible: LiveTriangulation.positionMode === "manual"
            Layout.fillWidth: true
            text: String(LiveTriangulation.manualLat)
            numericValuesOnly: true
            onEditingFinished: LiveTriangulation.manualLat = parseFloat(text) || 0
        }

        QGCLabel {
            visible: LiveTriangulation.positionMode === "manual"
            text: qsTr("خط الطول")
        }

        QGCTextField {
            visible: LiveTriangulation.positionMode === "manual"
            Layout.fillWidth: true
            text: String(LiveTriangulation.manualLon)
            numericValuesOnly: true
            onEditingFinished: LiveTriangulation.manualLon = parseFloat(text) || 0
        }

        QGCLabel { text: qsTr("مصدر الاتجاه") }

        QGCComboBox {
            Layout.fillWidth: true
            model: [qsTr("المحطة (من البيانات)"), qsTr("المركبة"), qsTr("يدوي")]
            currentIndex: LiveTriangulation.headingSource === "manual" ? 2
                          : (LiveTriangulation.headingSource === "vehicle" ? 1 : 0)
            onActivated: (index) => LiveTriangulation.headingSource =
                          (index === 2 ? "manual" : (index === 1 ? "vehicle" : "station"))
        }

        QGCLabel {
            visible: LiveTriangulation.headingSource === "manual"
            text: qsTr("الاتجاه (درجة)")
        }

        QGCTextField {
            visible: LiveTriangulation.headingSource === "manual"
            Layout.fillWidth: true
            text: String(LiveTriangulation.manualHeading)
            numericValuesOnly: true
            onEditingFinished: LiveTriangulation.manualHeading = parseFloat(text) || 0
        }
    }

    // ---------------------------------------------------------------------
    // Solver settings
    // ---------------------------------------------------------------------

    QGCLabel { text: qsTr("إعدادات التثليث"); font.bold: true }

    GridLayout {
        Layout.fillWidth: true
        columns: 2
        columnSpacing: ScreenTools.defaultFontPixelWidth
        rowSpacing: ScreenTools.defaultFontPixelHeight * 0.3

        QGCLabel { text: qsTr("أقصى عدد مصادر") }

        QGCTextField {
            Layout.fillWidth: true
            text: String(root._params.maxSources)
            numericValuesOnly: true
            onEditingFinished: root.setParam("maxSources", Math.max(1, Math.min(16, parseInt(text) || 4)))
        }

        QGCLabel { text: qsTr("أقل عدد نقاط متوافقة") }

        QGCTextField {
            Layout.fillWidth: true
            text: String(root._params.minInliers)
            numericValuesOnly: true
            onEditingFinished: root.setParam("minInliers", Math.max(2, Math.min(1000, parseInt(text) || 5)))
        }

        QGCLabel { text: qsTr("المدى (كم)") }

        QGCTextField {
            Layout.fillWidth: true
            text: String(root._params.rangeKm)
            numericValuesOnly: true
            onEditingFinished: root.setParam("rangeKm", Math.max(0.5, Math.min(200, parseFloat(text) || 10)))
        }

        QGCLabel { text: qsTr("أقصى عدد نقاط للرسم") }

        QGCTextField {
            Layout.fillWidth: true
            text: String(LiveTriangulationController.maxPoints)
            numericValuesOnly: true
            onEditingFinished: LiveTriangulationController.maxPoints =
                               Math.max(50, Math.min(6000, parseInt(text) || 800))
        }

        QGCCheckBox {
            Layout.columnSpan: 2
            text: qsTr("معايرة الإزاحة تلقائياً")
            checked: root._params.calibrate
            onClicked: root.setParam("calibrate", checked)
        }
    }

    // ---------------------------------------------------------------------
    // Display settings
    // ---------------------------------------------------------------------

    QGCLabel { text: qsTr("العرض على الخريطة"); font.bold: true }

    GridLayout {
        Layout.fillWidth: true
        columns: 2
        columnSpacing: ScreenTools.defaultFontPixelWidth
        rowSpacing: ScreenTools.defaultFontPixelHeight * 0.1

        QGCLabel { text: qsTr("نصف قطر الدقة (م)") }

        QGCTextField {
            Layout.fillWidth: true
            text: String(LiveTriangulationController.accuracyMeters)
            numericValuesOnly: true
            onEditingFinished: LiveTriangulationController.accuracyMeters =
                               Math.max(0, Math.min(5000, parseFloat(text) || 30))
        }

        QGCCheckBox {
            text: qsTr("المسار")
            checked: LiveTriangulationController.showPath
            onClicked: LiveTriangulationController.showPath = checked
        }

        QGCCheckBox {
            text: qsTr("أشعة الاتجاه")
            checked: LiveTriangulationController.showRays
            onClicked: LiveTriangulationController.showRays = checked
        }

        QGCCheckBox {
            text: qsTr("حلقة 1 كم")
            checked: LiveTriangulationController.show10k
            onClicked: LiveTriangulationController.show10k = checked
        }

        QGCCheckBox {
            text: qsTr("نقاط التوقع")
            checked: LiveTriangulationController.showPred
            onClicked: LiveTriangulationController.showPred = checked
        }

        QGCCheckBox {
            text: qsTr("التسميات")
            checked: LiveTriangulationController.showLabels
            onClicked: LiveTriangulationController.showLabels = checked
        }

        QGCCheckBox {
            text: qsTr("ملاءمة الخريطة للنتيجة")
            checked: LiveTriangulationController.autoFit
            onClicked: LiveTriangulationController.autoFit = checked
        }
    }

    // ---------------------------------------------------------------------
    // Result summary
    // ---------------------------------------------------------------------

    QGCLabel {
        Layout.fillWidth: true
        visible: !!root._result
        text: root._result
              ? qsTr("%1 مصدر · %2 نقطة · %3 مللي ثانية")
                    .arg(root._result.sources ? root._result.sources.length : 0)
                    .arg(root._result.n_points)
                    .arg(root._result.ms)
              : ""
        color: qgcPal.textSecondary
        font.pointSize: ScreenTools.smallFontPointSize
        elide: Text.ElideRight
    }

    QGCLabel {
        Layout.fillWidth: true
        visible: LiveTriangulationController.errorText.length > 0
        text: LiveTriangulationController.errorText
        color: "#ff6b6b"
        wrapMode: Text.WordWrap
        font.pointSize: ScreenTools.smallFontPointSize
    }

    QGCLabel { text: qsTr("الحفظ والتصدير"); font.bold: true }

    GridLayout {
        Layout.fillWidth: true
        columns: 2
        columnSpacing: ScreenTools.defaultFontPixelWidth
        rowSpacing: ScreenTools.defaultFontPixelHeight * 0.2

        QGCButton {
            Layout.fillWidth: true
            text: qsTr("سجلات CSV")
            enabled: LiveTriangulation.count > 0
            onClicked: root.saveLiveCsvClicked()
        }

        QGCButton {
            Layout.fillWidth: true
            text: qsTr("نتائج CSV")
            enabled: !!root._result
            onClicked: root.saveResultsCsvClicked()
        }

        QGCButton {
            Layout.fillWidth: true
            text: qsTr("GeoJSON")
            enabled: !!root._result
            onClicked: root.saveGeoJsonClicked()
        }

        QGCButton {
            Layout.fillWidth: true
            text: qsTr("تقرير HTML")
            enabled: !!root._result
            onClicked: root.saveReportClicked()
        }
    }
}
