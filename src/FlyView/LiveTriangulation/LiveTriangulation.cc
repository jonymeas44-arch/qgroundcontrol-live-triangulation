#include "LiveTriangulation.h"

#include <cmath>

#include <QtCore/QDir>
#include <QtCore/QFile>
#include <QtCore/QFileInfo>
#include <QtCore/QRegularExpression>
#include <QtNetwork/QNetworkReply>
#include <QtNetwork/QNetworkRequest>

#ifdef Q_OS_ANDROID
#include <QJniEnvironment>
#include <QJniObject>
#include <QtCore/qnativeinterface.h>
#endif

#include "QGCLoggingCategory.h"
#include "Utilities/Audio/AudioOutput.h"

#ifdef Q_OS_ANDROID
#include "Android/AndroidInterface.h"
#endif

QGC_LOGGING_CATEGORY(LiveTriangulationLog, "FlyView.LiveTriangulation")

static constexpr int kMaxSeenKeys = 500;
static constexpr int kTrimBatch    = 1000;

// ---------------------------------------------------------------------------
// Android: reach a LAN server that has no internet access
// ---------------------------------------------------------------------------
//
// When the Wi-Fi a phone is attached to has no internet connection, Android
// keeps the mobile data network as the process default and routes every HTTP
// request over it, so a request to a 192.168.x.x DOA server never leaves the
// device.  SignalStudio's LiveService.kt works around this by opening the
// connection on the Wi-Fi / Ethernet network explicitly; Qt has no API for
// that, so bind the whole process to that network instead.  Only used as a
// fallback: the first attempt always goes over the default network.
#ifdef Q_OS_ANDROID
static bool bindProcessToLan()
{
    QJniObject context = QNativeInterface::QAndroidApplication::context();
    if (!context.isValid()) {
        return false;
    }

    QJniObject cm = context.callObjectMethod(
        "getSystemService", "(Ljava/lang/String;)Ljava/lang/Object;",
        QJniObject::fromString(QStringLiteral("connectivity")).object<jstring>());
    if (!cm.isValid() || !cm.object()) {
        return false;
    }

    QJniObject networks = cm.callObjectMethod("getAllNetworks", "()[Landroid/net/Network;");
    if (!networks.isValid() || !networks.object()) {
        return false;
    }

    QJniEnvironment jni;
    JNIEnv* env = jni.jniEnv();
    if (!env) {
        return false;
    }

    jobjectArray array = static_cast<jobjectArray>(networks.object());
    const jsize count  = env->GetArrayLength(array);

    for (jsize i = 0; i < count; ++i) {
        jobject network = env->GetObjectArrayElement(array, i);
        if (!network) {
            continue;
        }

        QJniObject caps = cm.callObjectMethod(
            "getNetworkCapabilities", "(Landroid/net/Network;)Landroid/net/NetworkCapabilities;", network);

        bool isLan = false;
        if (caps.isValid() && caps.object()) {
            // NetworkCapabilities.TRANSPORT_WIFI == 1, TRANSPORT_ETHERNET == 3
            isLan = caps.callMethod<jboolean>("hasTransport", "(I)Z", jint(1))
                 || caps.callMethod<jboolean>("hasTransport", "(I)Z", jint(3));
        }

        if (isLan) {
            const jboolean bound = cm.callMethod<jboolean>("bindProcessToNetwork", "(Landroid/net/Network;)Z", network);
            env->DeleteLocalRef(network);
            return bound == JNI_TRUE;
        }

        env->DeleteLocalRef(network);
    }

    return false;
}
#else
static bool bindProcessToLan()
{
    return false;
}
#endif

LiveTriangulation::LiveTriangulation(QObject* parent)
    : QObject(parent)
{
    _networkManager = new QNetworkAccessManager(this);
    _timer          = new QTimer(this);
    _timer->setSingleShot(false);
    connect(_timer, &QTimer::timeout, this, &LiveTriangulation::_poll);
}

LiveTriangulation::~LiveTriangulation()
{
    if (_reply) {
        _reply->abort();
        _reply->deleteLater();
        _reply = nullptr;
    }
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

void LiveTriangulation::setRunning(bool running)
{
    if (_running == running) {
        return;
    }
    _running = running;
    emit runningChanged();

#ifdef Q_OS_ANDROID
    AndroidInterface::setBackgroundWork(AndroidInterface::BackgroundWork::LiveTriangulation, _running);
#endif

    if (_running) {
        _setStatus(tr("جارٍ الاتصال…"));
        _timer->start(qBound(250, _intervalMs, 60000));
        _poll();
    } else {
        _timer->stop();
        if (_reply) {
            _reply->abort();
        }
        _setStatus(tr("متوقف"));
    }
}

void LiveTriangulation::setUrl(const QString& url)
{
    if (_url == url) {
        return;
    }
    _url = url;
    emit urlChanged();
}

void LiveTriangulation::setIntervalMs(int intervalMs)
{
    intervalMs = qBound(250, intervalMs, 60000);
    if (_intervalMs == intervalMs) {
        return;
    }
    _intervalMs = intervalMs;
    emit intervalMsChanged();
    if (_timer->isActive()) {
        _timer->setInterval(_intervalMs);
    }
}

void LiveTriangulation::setThreshold(double threshold)
{
    if (qFuzzyCompare(_threshold, threshold)) {
        return;
    }
    _threshold = threshold;
    emit thresholdChanged();
}

void LiveTriangulation::setPositionMode(const QString& positionMode)
{
    if (_positionMode == positionMode) {
        return;
    }
    _positionMode = positionMode;
    emit positionModeChanged();
}

void LiveTriangulation::setManualLat(double lat)
{
    if (qFuzzyCompare(_manualLat, lat)) {
        return;
    }
    _manualLat = lat;
    emit manualLatChanged();
}

void LiveTriangulation::setManualLon(double lon)
{
    if (qFuzzyCompare(_manualLon, lon)) {
        return;
    }
    _manualLon = lon;
    emit manualLonChanged();
}

void LiveTriangulation::setHeadingSource(const QString& headingSource)
{
    if (_headingSource == headingSource) {
        return;
    }
    _headingSource = headingSource;
    emit headingSourceChanged();
}

void LiveTriangulation::setManualHeading(double heading)
{
    if (qFuzzyCompare(_manualHeading, heading)) {
        return;
    }
    _manualHeading = heading;
    emit manualHeadingChanged();
}

void LiveTriangulation::setMaxLines(int maxLines)
{
    maxLines = qMax(100, maxLines);
    if (_maxLines == maxLines) {
        return;
    }
    _maxLines = maxLines;
    emit maxLinesChanged();
}

void LiveTriangulation::setAudioEnabled(bool enabled)
{
    if (_audioEnabled == enabled) {
        return;
    }
    _audioEnabled = enabled;
    emit audioEnabledChanged();
}

// ---------------------------------------------------------------------------
// QML API
// ---------------------------------------------------------------------------

void LiveTriangulation::start()
{
    setRunning(true);
}

void LiveTriangulation::stop()
{
    setRunning(false);
}

void LiveTriangulation::clear()
{
    _lines.clear();
    _seen.clear();
    _seenOrder.clear();
    _last.clear();
    emit countChanged();
    emit lastChanged();
    _bumpRev();
}

QString LiveTriangulation::csvText() const
{
    return _lines.join(QLatin1Char('\n'));
}

bool LiveTriangulation::writeTextFile(const QString& filename, const QString& text) const
{
    if (filename.isEmpty()) {
        return false;
    }

    QFileInfo info(filename);
    QDir dir = info.absoluteDir();
    if (!dir.exists() && !dir.mkpath(QStringLiteral("."))) {
        qCWarning(LiveTriangulationLog) << "Unable to create folder" << dir.absolutePath();
        return false;
    }

    QFile file(filename);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        qCWarning(LiveTriangulationLog) << "Unable to open" << filename << file.errorString();
        return false;
    }

    const QByteArray data = text.toUtf8();
    if (file.write(data) != data.size()) {
        qCWarning(LiveTriangulationLog) << "Short write to" << filename;
        file.close();
        return false;
    }
    file.close();
    return true;
}

void LiveTriangulation::setVehiclePose(double lat, double lon, double headingDeg, bool valid)
{
    _vehiclePoseValid = valid && std::isfinite(lat) && std::isfinite(lon) && (lat != 0.0 || lon != 0.0);
    _vehicleLat       = lat;
    _vehicleLon       = lon;
    _vehicleHeading   = std::isfinite(headingDeg) ? headingDeg : 0.0;
}

// ---------------------------------------------------------------------------
// HTTP polling
// ---------------------------------------------------------------------------

void LiveTriangulation::_setStatus(const QString& status)
{
    if (_status == status) {
        return;
    }
    _status = status;
    emit statusChanged();
}

void LiveTriangulation::_bumpRev()
{
    ++_rev;
    emit revChanged();
}

void LiveTriangulation::_setError(const QString& error)
{
    if (_lastError == error) {
        return;
    }
    _lastError = error;
    emit diagnosticsChanged();
}

void LiveTriangulation::_poll()
{
    if (!_running || _reply) {
        return;
    }
    _request();
}

void LiveTriangulation::_request()
{
    if (_reply) {
        return;
    }

    QString url = _url.trimmed();
    if (!url.contains(QStringLiteral("://"))) {
        url.prepend(QStringLiteral("http://"));
    }

    QNetworkRequest request{QUrl(url)};
    request.setTransferTimeout(5000);
    request.setAttribute(QNetworkRequest::CacheLoadControlAttribute, QNetworkRequest::AlwaysNetwork);

    _reply = _networkManager->get(request);
    connect(_reply, &QNetworkReply::finished, this, &LiveTriangulation::_replyFinished);
}

void LiveTriangulation::testConnection()
{
    if (_reply) {
        return;
    }
    _testMode = true;
    _setStatus(tr("جارٍ اختبار الاتصال…"));
    _request();
}

void LiveTriangulation::_replyFinished()
{
    QNetworkReply* reply = qobject_cast<QNetworkReply*>(sender());
    if (!reply) {
        return;
    }
    reply->deleteLater();
    if (_reply == reply) {
        _reply = nullptr;
    }

    const bool wasTest = _testMode;

    if (!_running && !wasTest) {
        _testMode = false;
        return;
    }

    if (reply->error() != QNetworkReply::NoError) {
        const QString error = reply->errorString();
        _setError(error);
        _setStatus(tr("لا يوجد اتصال: %1").arg(error));

        // On Android a Wi-Fi LAN without internet is not the process default
        // network, so the very first request can fail while the server is
        // perfectly reachable.  Bind the process to the LAN network and retry
        // once; a successful reply clears the flag again.
        if (!_lanRetried) {
            _lanRetried = true;
            if (bindProcessToLan()) {
                qCInfo(LiveTriangulationLog) << "Retrying on the LAN network";
                _testMode = wasTest;
                QTimer::singleShot(0, this, [this]() { _request(); });
                return;
            }
        }

        _testMode = false;
        return;
    }

    const int statusCode = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    if (statusCode != 200) {
        const QString error = QStringLiteral("HTTP %1").arg(statusCode);
        _setError(error);
        _setStatus(tr("لا يوجد اتصال: %1").arg(error));
        _testMode = false;
        return;
    }

    _lanRetried = false;
    _setError(QString());

    const QString body = QString::fromUtf8(reply->readAll());

    static const QRegularExpression lineSplit(QStringLiteral("\\r?\\n|<br\\s*/?>"),
                                              QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression tagStrip(QStringLiteral("<[^>]*>"));

    // Diagnostics: byte count and the beginning of the page, tags removed, so
    // that a wrong URL (HTML error page) or an unexpected record format can be
    // recognised from the panel.
    _lastBytes = static_cast<int>(body.size());
    QString preview = body;
    preview.remove(tagStrip);
    preview = preview.simplified();
    if (preview.size() > 220) {
        preview = preview.left(220) + QStringLiteral("…");
    }
    if (_lastPreview != preview) {
        _lastPreview = preview;
        emit diagnosticsChanged();
    }

    int valid = 0;
    int added = 0;

    const QStringList rawLines = body.split(lineSplit);
    for (const QString& rawLine : rawLines) {
        QString line = rawLine;
        line.remove(tagStrip);
        if (line.trimmed().isEmpty()) {
            continue;
        }

        const QStringList fields = line.split(QLatin1Char(','));
        if (fields.count() < 11) {
            continue;
        }

        QStringList trimmed;
        trimmed.reserve(fields.count());
        for (const QString& field : fields) {
            trimmed.append(field.trimmed());
        }

        bool okTime = false;
        trimmed.at(0).toLongLong(&okTime);
        if (!okTime) {
            continue;
        }
        bool okBearing = false;
        trimmed.at(1).toDouble(&okBearing);
        if (!okBearing) {
            continue;
        }
        bool okPower = false;
        trimmed.at(3).toDouble(&okPower);
        if (!okPower) {
            continue;
        }

        valid++;

        const QString key = trimmed.at(0) + QLatin1Char('/') + trimmed.at(4) + QLatin1Char('/') + trimmed.at(7);
        if (_seen.contains(key)) {
            continue;
        }
        _seen.insert(key);
        _seenOrder.append(key);
        while (_seenOrder.count() > kMaxSeenKeys) {
            _seen.remove(_seenOrder.takeFirst());
        }

        _appendRecord(trimmed);
        ++added;
    }

    if (added > 0 && _audioEnabled) {
        AudioOutput::instance()->say(tr("تم استقبال بيانات تثليث جديدة"));
    }

    if (valid > 0) {
        _setStatus(tr("متصل — يستقبل البيانات"));
    } else {
        _setStatus(tr("متصل — لا توجد سجلات صالحة"));
    }

    _testMode = false;
}

void LiveTriangulation::_appendRecord(const QStringList& fields)
{
    QStringList record = fields;
    while (!record.isEmpty() && record.last().isEmpty()) {
        record.removeLast();
    }

    if (record.count() < 10) {
        return;
    }

    const double power = record.at(3).toDouble();

    // --- position ---------------------------------------------------------
    const double recLat = record.at(8).toDouble();
    const double recLon = record.at(9).toDouble();
    const bool missing  = (recLat == 0.0 && recLon == 0.0);

    if (_positionMode == QLatin1String("manual")) {
        record[8] = QString::number(_manualLat, 'f', 6);
        record[9] = QString::number(_manualLon, 'f', 6);
    } else if ((_positionMode == QLatin1String("vehicle") || missing) && _vehiclePoseValid) {
        record[8] = QString::number(_vehicleLat, 'f', 6);
        record[9] = QString::number(_vehicleLon, 'f', 6);
    }

    // --- heading ----------------------------------------------------------
    bool haveHeading = false;
    double heading   = 0.0;
    if (_headingSource == QLatin1String("manual")) {
        heading     = _manualHeading;
        haveHeading = true;
    } else if (_headingSource == QLatin1String("vehicle") && _vehiclePoseValid) {
        heading     = _vehicleHeading;
        haveHeading = true;
    }

    if (haveHeading && record.count() > 12) {
        record[10] = QString::number(heading, 'f', 1);
        record[11] = QString::number(heading, 'f', 1);
        record[12] = QStringLiteral("GPS");
    }

    _lines.append(record.join(QStringLiteral(", ")));

    if (_lines.count() > _maxLines) {
        _lines = _lines.mid(qMin(kTrimBatch, _lines.count()));
    }

    _last = QVariantMap{
        {QStringLiteral("freq"),  record.value(4)},
        {QStringLiteral("power"), power},
        {QStringLiteral("conf"),  record.value(2)},
        {QStringLiteral("doa"),   record.value(1)},
        {QStringLiteral("lat"),   record.value(8)},
        {QStringLiteral("lon"),   record.value(9)},
    };

    emit countChanged();
    emit lastChanged();
    _bumpRev();
}
