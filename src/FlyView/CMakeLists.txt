# ============================================================================
# Flight Display Module
# In-flight view, telemetry displays, and vehicle control UI
# ============================================================================

# LiveTriangulation is a C++ QML singleton (QML_ELEMENT + QML_SINGLETON). Its
# sources belong to the library target itself (the pattern QGCLogging uses):
# qmltyperegistrar emits `#include <LiveTriangulation.h>` for the generated
# registration file, so the header's own directory must be on the include path.
qt_add_library(
    FlyViewModule STATIC
    LiveTriangulation/LiveTriangulation.cc
    LiveTriangulation/LiveTriangulation.h
)

# LiveTriangulationController is a QML singleton (pragma Singleton)
set_source_files_properties(LiveTriangulationController.qml PROPERTIES QT_QML_SINGLETON_TYPE TRUE)

# The worker script is loaded by a WorkerScript object, never imported from
# QML, so it must not get a qmldir entry.
set_source_files_properties(LiveTriangulationWorker.js PROPERTIES QT_QML_SKIP_QMDIR_ENTRY TRUE)

qt_add_qml_module(
    FlyViewModule
    URI QGroundControl.FlyView
    VERSION 1.0
    RESOURCE_PREFIX /qml
    QML_FILES
        CustomGuidedActionsController.qml
        DefaultChecklist.qml
        FixedWingChecklist.qml
        FlyView.qml
        FlyViewAdditionalActionsButton.qml
        FlyViewAdditionalActionsList.qml
        FlyViewAdditionalActionsPanel.qml
        FlyViewAdditionalCustomActionsList.qml
        FlyViewBottomRightRowLayout.qml
        FlyViewCustomLayer.qml
        FlyViewGeoMap.qml
        FlyViewGeoMapAdapter.qml
        FlyViewGeoMapChrome.qml
        FlyViewGeoProximityRadar.qml
        FlyViewInstrumentPanel.qml
        FlyViewGripperButton.qml
        FlyViewGripperDropPanel.qml
        FlyViewMapClickDropPanel.qml
        FlyViewMissionCompleteDialog.qml
        FlyViewOccluders.qml
        FlyViewOccluderViewer.qml
        FlyViewToolStrip.qml
        FlyViewToolStripActionList.qml
        FlyViewTopRightColumnLayout.qml
        FlyViewTopRightPanel.qml
        FlyViewVideo.qml
        FlyViewWidgetLayer.qml
        GuidedActionConfirm.qml
        GuidedActionLand.qml
        GuidedActionPause.qml
        GuidedActionRTL.qml
        GuidedActionsController.qml
        GuidedActionTakeoff.qml
        GuidedToolStripAction.qml
        GuidedValueSlider.qml
        LiveTriangulationController.qml
        LiveTriangulationExport.js
        LiveTriangulationMapItems.qml
        LiveTriangulationOverlay.qml
        LiveTriangulationPanel.qml
        LiveTriangulationWorker.js
        MultiRotorChecklist.qml
        MultiVehicleList.qml
        ObstacleDistanceOverlay.qml
        ObstacleDistanceOverlayMap.qml
        ObstacleDistanceOverlayVideo.qml
        OnScreenGimbalController.qml
        PreFlightBatteryCheck.qml
        PreFlightCheckList.qml
        PreFlightGPSCheck.qml
        PreFlightRCCheck.qml
        PreFlightSensorsHealthCheck.qml
        PreFlightSoundCheck.qml
        PreVehicleCheckList.qml
        PreVehicleChecks.qml
        ProximityRadarValues.qml
        ProximityRadarVideoView.qml
        RoverChecklist.qml
        SubChecklist.qml
        TelemetryValuesBar.qml
        TerrainProgress.qml
        VehicleWarnings.qml
        VirtualJoystick.qml
        VTOLChecklist.qml
    NO_PLUGIN
)

target_link_libraries(
    FlyViewModule
    PUBLIC
        Qt6::Core
        Qt6::Network
        Qt6::Qml
        Qt6::QmlIntegration
    PRIVATE
        QGCLogging
)

# qmltyperegistrar includes the QML_ELEMENT header by name, so both the module
# directory and the LiveTriangulation subdirectory must be searchable.
target_include_directories(
    FlyViewModule
    PUBLIC
        ${CMAKE_CURRENT_SOURCE_DIR}
        ${CMAKE_CURRENT_SOURCE_DIR}/LiveTriangulation
)

qt_add_resources(
    FlyViewModule flyview_resources
    PREFIX "/res"
    BASE "${CMAKE_SOURCE_DIR}/resources"
    FILES
        "${CMAKE_SOURCE_DIR}/resources/Gripper.svg"
        "${CMAKE_SOURCE_DIR}/resources/land.svg"
        "${CMAKE_SOURCE_DIR}/resources/NoVideoBackground.jpg"
        "${CMAKE_SOURCE_DIR}/resources/pause-mission.svg"
)

qt_add_resources(
    FlyViewModule flyview_qmlimages
    PREFIX "/qmlimages"
    BASE "${CMAKE_SOURCE_DIR}/resources"
    FILES
        "${CMAKE_SOURCE_DIR}/resources/check.svg"
)
