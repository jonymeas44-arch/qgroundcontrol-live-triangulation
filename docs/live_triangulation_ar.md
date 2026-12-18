# العرض المباشر للتثليث في QGroundControl

هذا الفرع من QGroundControl يضيف إلى شاشة الطيران (Fly View) ميزة **التثليث المباشر**
المنقولة من تطبيق SignalStudio: زر تشغيل/إيقاف، محرّك التثليث (DF) كما هو، عرض النتائج
على خريطة QGroundControl، وحفظ السجلات والنتائج.

## 1. ما الذي أُضيف بالضبط

| الملف | الدور |
| --- | --- |
| `src/FlyView/LiveTriangulation/LiveTriangulation.h/.cc` | صنف C++ (QML singleton باسم `LiveTriangulation`) يقرأ نقطة نهاية DOA عبر HTTP كل فترة، ينظّف السجلات ويكرّر إزالتها، يخزّنها في مخزن CSV محدود الحجم (6000 سطر)، ويكتب الملفات على القرص. |
| `src/FlyView/LiveTriangulationWorker.js` | محرّك التثليث `DF` (نفس خوارزميات SignalStudio) بعد تحويله من المولّدات (generators) إلى دوال عادية، يعمل داخل `WorkerScript` أي في خيط منفصل عن واجهة المستخدم. |
| `src/FlyView/LiveTriangulationController.qml` | QML singleton يدير الـ WorkerScript: `locate(csvText)`، `requestFull()`، `clear()`، معاملات الحل، وإعدادات العرض. |
| `src/FlyView/LiveTriangulationMapItems.qml` | يرسم النتيجة على `GeoMap`: المسار، نقطة البداية/النهاية، دائرة الدقة، أشعة الاتجاه، دوائر r50/r95 لكل مصدر، حلقة 1 كم ونقاط التوقّع الخمس، ودبابيس المصادر مع تسمياتها. |
| `src/FlyView/LiveTriangulationPanel.qml` | لوحة الإعدادات والحالة وأزرار الحل والمسح والتصدير. |
| `src/FlyView/LiveTriangulationOverlay.qml` | الزر العائم «▶ مباشر» + اللوحة غير النمطية، دفع موقع المركبة واتجاهها إلى الالتقاط، الجدولة الزمنية للحل، حفظ الإعدادات، ونافذة الحفظ. |
| `src/FlyView/LiveTriangulationExport.js` | تصدير النتائج: CSV، GeoJSON، وتقرير HTML عربي مستقل (RTL). |

ملفات QGroundControl التي عُدّلت (تعديلات صغيرة فقط):

* `src/FlyView/FlyViewGeoMap.qml` — إضافة عنصر `LiveTriangulationMapItems` كابن للخريطة.
* `src/FlyView/FlyViewWidgetLayer.qml` — إضافة `LiveTriangulationOverlay` فوق طبقة الأدوات.
* `src/FlyView/CMakeLists.txt` — تسجيل الملفات الجديدة في وحدة `QGroundControl.FlyView`.

## 2. طريقة الاستخدام

1. افتح شاشة الطيران. سيظهر زر **«▶ مباشر»** أسفل شريط الأدوات على يسار الخريطة.
2. اضغط الزر لتفتح اللوحة، ثم اضبط **العنوان** (الافتراضي
   `http://192.168.50.5:8081/DOA_value.html`) والفترة (مللي ثانية) وحد القدرة.
3. **مصدر الموقع**: «المركبة» (موقع QGC الفعلي) أو «يدوي» (خط عرض/طول ثابت).
   **مصدر الاتجاه**: من بيانات المحطة، أو من المركبة، أو يدوي.
4. اضغط **«▶ بدء»**. يبدأ الالتقاط فورًا؛ وكلما وصلت سجلات جديدة يُعاد الحل تلقائيًا
   بعد 1.5 ثانية من آخر سجل (الحل يعمل في خيط منفصل فلا تتجمّد الواجهة).
5. تظهر النتيجة على الخريطة مباشرة، وتُضبط الخريطة تلقائيًا على حدود النتيجة (يمكن
   إيقاف ذلك من «ملاءمة الخريطة للنتيجة»).
6. **«حلّ الآن»** يعيد الحل يدويًا، و**«مسح»** يفرّغ السجلات والنتيجة.
7. **الحفظ والتصدير**: سجلات CSV (البيانات الخام كما وصلت)، نتائج CSV، GeoJSON،
   تقرير HTML. تُفتح نافذة حفظ QGC القياسية ويُكتب الملف في مجلد الحفظ المضبوط في
   إعدادات QGC.

كل الإعدادات تُحفظ تلقائيًا (مفاتيح `liveTri.*`) وتُستعاد عند التشغيل التالي.

## 3. ملاحظات تقنية

* **الأداء**: حل 6000 سجل يستغرق نحو 6.5 ثانية على جهاز مكتبي؛ لذلك يعمل المحرّك في
  `WorkerScript`. النتيجة المرسلة للخريطة مُقلّصة (نقاط مُبعثرة حتى 800 نقطة، بدون
  خرائط الحرارة والكنتورات) بينما يحتفظ `fullResult` بكل النقاط للتصدير.
* **نقاط التوقّع**: في SignalStudio تُرتَّب نقاط التوقّع الخمس حسب ارتفاع التضاريس
  (DEM). لا يوجد DEM داخل QGC، لذا تُوزَّع النقاط على الحلقات الخمس (0.2 … 1.0 من
  نصف القطر 1 كم) بفصل زاوي ≥ 55° فقط.
* **بدون صفير**: `AudioOutput` في QGC مخصّص للنطق (TTS) ولا يوفّر نغمة قصيرة، لذا لم
  يُنقل خيار «beep».
* **صيغة السجلات** هي نفس صيغة SignalStudio: 13 حقلًا على الأقل
  `t, rel, conf, pow, freq, ant, ?, ?, lat, lon, gh, ch, mode`؛ السجلات التي يقل
  عدد حقولها عن 11 تُتجاهل، وتُزال التكرارات حسب `t/freq/الحقل السابع`.

## 4. البناء (Android)

المشروع يتطلّب (انظر `.github/build-config.json`):

* Qt **6.12.0** لـ Android (arm64-v8a) + وحدات:
  `qtgraphs qtpositioning qtspeech qtmultimedia qtserialport qtimageformats
  qtshadertools qtconnectivity qtquick3d qtsensors qtscxml qtwebsockets qthttpserver`
* Android SDK: platform **36**، build-tools **36.0.0**، minSdk **28**
* Android NDK **r27c** (27.2.12479018)
* JDK **21**، CMake ≥ 3.28، Ninja

```bash
export QT_HOST_PATH=$HOME/Qt/6.12.0/gcc_64
export QT_TARGET_ROOT_DIR=$HOME/Qt/6.12.0/android_arm64
export ANDROID_NDK=$ANDROID_SDK_ROOT/ndk/27.2.12479018
export ANDROID_MIN_SDK=28
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64

cmake --preset Android
cmake --build --preset Android -j
```

ينتج `androiddeployqt` حزمة APK/AAB في `build/Android/android-build/build/outputs/apk/`.
للبناء التنقيحي استخدم `--preset Android-debug`.

### بناء سطح المكتب (للتجربة السريعة)

```bash
cmake -B build -G Ninja -DCMAKE_PREFIX_PATH=$HOME/Qt/6.12.0/gcc_64
cmake --build build -j
```

ثم شغّل التطبيق وافتح شاشة الطيران مع وصلة وهمية (Mock Link) لتجربة الميزة.

### البناء على GitHub Actions (بدون أي أداة على جهازك)

المستودع يحتوي سير عمل جاهزًا: `.github/workflows/android-live-triangulation.yml`.
وهو يعيد استخدام الإجراءات المركّبة الأصلية للمشروع في `.github/actions/`
(`build-setup`، `install-dependencies`، `cmake-configure`، `cmake-build`) لأنها
تعرف كيف تُنزّل حزمة Qt 6.12.0 لأندرويد من مصدر QGC؛ فحزمة `aqtinstall` العامة
على `download.qt.io` لا تحتوي 6.12.0 أصلًا.

خطوات التشغيل:

1. أنشئ مستودعًا جديدًا على GitHub وارفع محتويات هذا المجلد إليه (أو استخدم
   مستودعًا موجودًا لك).
2. من تبويب **Actions** اختر سير العمل **Android (Live Triangulation)** ثم
   اضغط **Run workflow**. يعمل أيضًا تلقائيًا عند الدفع إلى `master`/`main`
   إذا تغيّر شيء داخل `src/`.
3. المهمة الوحيدة `android` تعمل على `ubuntu-latest` وتُنشئ:
   * `QGroundControl-live-triangulation-debug-apk` — ملف APK موقّع بمفتاح
     تصحيح (debug) مؤقت، صالح للتثبيت على أندرويد 9 (API 28) فأحدث، لمعمارية
     `arm64-v8a`.
   * `qgc-build-log` — سجل البناء، يُرفع فقط عند الفشل.

مدة البناء المتوقعة 60–90 دقيقة في أول تشغيل (تنزيل Qt وSDK/NDK)، وتقلّ كثيرًا
بعد ذلك بفضل ذاكرة التخزين المؤقت. لا يحتاج السير العمل إلى أي أسرار
(secrets): مفتاح التوقيع يُولَّد لحظيًا عبر
`tools/ci/android/android_sdk_helper.py debug-keystore`.

للبناء بإصدار Release موقّع بمفتاحك الخاص، أضف `deploy/android/android_release.keystore`
إلى المستودع وأضف سرًّا باسم `ANDROID_KEYSTORE_PASSWORD`، ثم غيّر `build-type`
و`preset` إلى `Release` و`Android` وأزل خطوة إنشاء مفتاح التصحيح.
