#pragma once

#include <QtCore/QList>
#include <QtCore/QObject>
#include <QtCore/QSet>
#include <QtCore/QString>
#include <QtCore/QStringList>
#include <QtCore/QTimer>
#include <QtCore/QVariantMap>
#include <QtNetwork/QNetworkAccessManager>
#include <QtQmlIntegration/QtQmlIntegration>

class QNetworkReply;

/// \brief Live DOA capture for the live triangulation feature.
///
/// This is the QGroundControl counterpart of SignalStudio's LiveService.kt: it
/// polls a DOA HTTP endpoint (DOA_value.html) on a timer, keeps the de-duplicated
/// records in a bounded CSV store and hands the text over to the triangulation
/// engine which runs in a WorkerScript thread.
///
/// Position and heading are normally taken from the vehicle (QGC already has
/// them), but the same "station / manual / vehicle" override modes as the
/// Android app are supported.
class LiveTriangulation : public QObject
{
    Q_OBJECT
    QML_ELEMENT
    QML_SINGLETON

    // clang-format off
    Q_PROPERTY(bool        running       READ running       WRITE setRunning       NOTIFY runningChanged)
    Q_PROPERTY(QString     url           READ url           WRITE setUrl           NOTIFY urlChanged)
    Q_PROPERTY(int         intervalMs    READ intervalMs    WRITE setIntervalMs    NOTIFY intervalMsChanged)
    Q_PROPERTY(double      threshold     READ threshold     WRITE setThreshold     NOTIFY thresholdChanged)
    Q_PROPERTY(QString     positionMode  READ positionMode  WRITE setPositionMode  NOTIFY positionModeChanged)
    Q_PROPERTY(double      manualLat     READ manualLat     WRITE setManualLat     NOTIFY manualLatChanged)
    Q_PROPERTY(double      manualLon     READ manualLon     WRITE setManualLon     NOTIFY manualLonChanged)
    Q_PROPERTY(QString     headingSource READ headingSource WRITE setHeadingSource NOTIFY headingSourceChanged)
    Q_PROPERTY(double      manualHeading READ manualHeading WRITE setManualHeading NOTIFY manualHeadingChanged)
    Q_PROPERTY(int         maxLines      READ maxLines      WRITE setMaxLines      NOTIFY maxLinesChanged)
    Q_PROPERTY(bool        audioEnabled  READ audioEnabled  WRITE setAudioEnabled  NOTIFY audioEnabledChanged)
    Q_PROPERTY(QString     status        READ status                               NOTIFY statusChanged)
    Q_PROPERTY(int         count         READ count                                NOTIFY countChanged)
    Q_PROPERTY(int         rev           READ rev                                  NOTIFY revChanged)
    Q_PROPERTY(QVariantMap last          READ last                                 NOTIFY lastChanged)
    // Diagnostics: what the last HTTP request actually did.  Shown in the panel
    // so that a wrong URL, an unreachable server or an unexpected page format
    // can be told apart without a debugger.
    Q_PROPERTY(QString     lastError     READ lastError                            NOTIFY diagnosticsChanged)
    Q_PROPERTY(int         lastBytes     READ lastBytes                            NOTIFY diagnosticsChanged)
    Q_PROPERTY(QString     lastPreview   READ lastPreview                          NOTIFY diagnosticsChanged)
    // clang-format on

public:
    explicit LiveTriangulation(QObject* parent = nullptr);
    ~LiveTriangulation() override;

    // -- properties ---------------------------------------------------------
    bool running() const { return _running; }
    void setRunning(bool running);

    QString url() const { return _url; }
    void setUrl(const QString& url);

    int intervalMs() const { return _intervalMs; }
    void setIntervalMs(int intervalMs);

    double threshold() const { return _threshold; }
    void setThreshold(double threshold);

    QString positionMode() const { return _positionMode; }
    void setPositionMode(const QString& positionMode);

    double manualLat() const { return _manualLat; }
    void setManualLat(double lat);

    double manualLon() const { return _manualLon; }
    void setManualLon(double lon);

    QString headingSource() const { return _headingSource; }
    void setHeadingSource(const QString& headingSource);

    double manualHeading() const { return _manualHeading; }
    void setManualHeading(double heading);

    int maxLines() const { return _maxLines; }
    void setMaxLines(int maxLines);

    bool audioEnabled() const { return _audioEnabled; }
    void setAudioEnabled(bool enabled);

    QString status() const { return _status; }
    int count() const { return static_cast<int>(_lines.count()); }
    int rev() const { return _rev; }
    QVariantMap last() const { return _last; }
    QString lastError() const { return _lastError; }
    int lastBytes() const { return _lastBytes; }
    QString lastPreview() const { return _lastPreview; }

    // -- QML API ------------------------------------------------------------
    /// Start/stop polling. start() is idempotent.
    Q_INVOKABLE void start();
    Q_INVOKABLE void stop();

    /// Drop every stored record (the capture keeps running if it was running).
    Q_INVOKABLE void clear();

    /// The whole captured session as CSV text (one record per line).
    Q_INVOKABLE QString csvText() const;

    /// Write text to a local file. Used for the CSV export and the HTML report.
    Q_INVOKABLE bool writeTextFile(const QString& filename, const QString& text) const;

    /// Latest vehicle pose, pushed from QML (vehicle position / heading).
    Q_INVOKABLE void setVehiclePose(double lat, double lon, double headingDeg, bool valid);

    /// Fetch the URL once, right now, and report the outcome through status /
    /// lastError / lastBytes / lastPreview.  Does not start the timer.
    Q_INVOKABLE void testConnection();

signals:
    void runningChanged();
    void urlChanged();
    void intervalMsChanged();
    void thresholdChanged();
    void positionModeChanged();
    void manualLatChanged();
    void manualLonChanged();
    void headingSourceChanged();
    void manualHeadingChanged();
    void maxLinesChanged();
    void audioEnabledChanged();
    void statusChanged();
    void countChanged();
    void revChanged();
    void lastChanged();
    void diagnosticsChanged();

private slots:
    void _poll();
    void _replyFinished();

private:
    void _setStatus(const QString& status);
    void _setError(const QString& error);
    void _request();
    void _appendRecord(const QStringList& fields);
    void _bumpRev();

    QNetworkAccessManager* _networkManager = nullptr;
    QNetworkReply*         _reply          = nullptr;
    QTimer*                _timer          = nullptr;

    bool    _running       = false;
    QString _url           = QStringLiteral("http://192.168.50.5:8081/DOA_value.html");
    int     _intervalMs    = 1000;
    double  _threshold     = 0.0;
    QString _positionMode  = QStringLiteral("vehicle");
    double  _manualLat     = 0.0;
    double  _manualLon     = 0.0;
    QString _headingSource = QStringLiteral("station");
    double  _manualHeading = 0.0;
    int     _maxLines      = 6000;
    bool    _audioEnabled  = true;

    QString       _status;
    QStringList   _lines;
    QSet<QString> _seen;
    QStringList   _seenOrder;
    QVariantMap   _last;
    int           _rev = 0;

    // Diagnostics
    QString _lastError;
    QString _lastPreview;
    int     _lastBytes  = 0;
    bool    _testMode   = false;
    bool    _lanRetried = false;

    // Vehicle pose pushed from QML
    bool   _vehiclePoseValid = false;
    double _vehicleLat       = 0.0;
    double _vehicleLon       = 0.0;
    double _vehicleHeading   = 0.0;
};
