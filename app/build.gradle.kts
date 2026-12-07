plugins {
    id("com.android.application") version "8.13.0"
}

android {
    namespace = "cn.evotracker.android"
    compileSdk = 36
    buildFeatures { buildConfig = true }
    if (providers.gradleProperty("evoPreview").isPresent) {
        buildTypes.named("debug") { applicationIdSuffix = ".premium" }
    }

    defaultConfig {
        applicationId = "cn.evotracker.android"
        minSdk = 28
        targetSdk = 36
        versionCode = 26
        versionName = "0.5.10"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.core:core:1.13.1")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
}

val clientSource = rootProject.file("client")
val miniAssets = layout.buildDirectory.dir("generated/miniapp")
val buildMiniProgram by tasks.registering(Exec::class) {
    inputs.dir(clientSource)
    inputs.file(rootProject.file("tools/build-miniprogram.mjs"))
    outputs.dir(miniAssets)
    commandLine("node", rootProject.file("tools/build-miniprogram.mjs"), clientSource, miniAssets.get().asFile)
}
android.sourceSets.getByName("main").assets.srcDir(miniAssets)
tasks.named("preBuild") { dependsOn(buildMiniProgram) }
