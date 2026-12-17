# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# Keep Android entry points & Foreground Service referenced by AndroidManifest.xml
-keep class com.devicedesk.app.MainActivity { *; }
-keep class com.devicedesk.app.MainApplication { *; }
-keep class com.devicedesk.app.BackgroundLocationService { *; }

# Keep @ReactMethod native bridge entry points used by React Native JS bridge
-keepclassmembers class * extends com.facebook.react.bridge.ReactContextBaseJavaModule {
  @com.facebook.react.bridge.ReactMethod <methods>;
}
-keepclassmembers class * extends com.facebook.react.bridge.BaseJavaModule {
  @com.facebook.react.bridge.ReactMethod <methods>;
}

# Keep WebView JS bridge methods
-keepclassmembers class * {
  @android.webkit.JavascriptInterface <methods>;
}

# Silence optional compile-time annotation warnings in third-party dependencies
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn javax.annotation.**
-dontwarn org.conscrypt.**
-dontwarn com.google.errorprone.annotations.**
