plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
android {
    namespace = "com.pixelmod.launcher"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.pixelmod.launcher"
        minSdk = 34
        ndk { abiFilters += "arm64-v8a" }
        targetSdk = 35
        versionCode = 5
        versionName = "5.0"
    }
    flavorDimensions += "device"
    productFlavors {
        create("pixel8") {
            dimension = "device"
            manifestPlaceholders["appLabel"] = "PixelMod Launcher"
        }
        create("pixel5a") {
            dimension = "device"
            applicationIdSuffix = ".p5a"
            manifestPlaceholders["appLabel"] = "PixelMod 5a"
        }
    }
    buildTypes {
        release {
            // Optimised build: Compose is far smoother than in debug builds.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            // Personal sideloading only; replace with your own key to distribute.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true }
    // proot must exist as a real file so it can be executed.
    packaging { jniLibs { useLegacyPackaging = true } }
    testOptions { unitTests { isIncludeAndroidResources = true } }
}
dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.media3:media3-exoplayer:1.5.1")
    implementation("androidx.media3:media3-ui:1.5.1")
    implementation("androidx.media3:media3-transformer:1.5.1")
    implementation("androidx.media3:media3-effect:1.5.1")
}
