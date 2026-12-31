plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.arcsmiths.vegapulse"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.arcsmiths.vegapulse"
        minSdk = 22
        targetSdk = 35
        versionCode = 4
        versionName = "0.4.0"
    }
    buildFeatures { buildConfig = true }
    flavorDimensions += "edition"
    productFlavors {
        create("appstore") {
            dimension = "edition"
            buildConfigField("boolean", "APPSTORE_EDITION", "true")
        }
        create("full") {
            dimension = "edition"
            applicationIdSuffix = ".full"
            buildConfigField("boolean", "APPSTORE_EDITION", "false")
        }
    }
    val releaseStore = System.getenv("FIREOS_KEYSTORE")
    if (!releaseStore.isNullOrBlank()) {
        signingConfigs.create("distribution") {
            storeFile = rootProject.file(releaseStore)
            storePassword = System.getenv("FIREOS_STORE_PASSWORD")
            keyAlias = System.getenv("FIREOS_KEY_ALIAS")
            keyPassword = System.getenv("FIREOS_KEY_PASSWORD")
        }
    }
    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("distribution") ?: signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    sourceSets["main"].assets.setSrcDirs(emptyList<String>())
}

abstract class PrepareWeb : Exec() {
    @get:OutputDirectory abstract val assetsDir: DirectoryProperty
}

val webTasks = listOf("appstore", "full").associateWith { edition ->
    val label = edition.replaceFirstChar { it.uppercase() }
    val web = rootProject.file("../web")
    val script = rootProject.file("../scripts/build-fireos-apk.mjs")
    tasks.register<PrepareWeb>("prepare${label}Web") {
        inputs.files(script, rootProject.file("../scripts/sync-web-assets.mjs"), rootProject.file("../package.json"))
        inputs.files(fileTree(web) { exclude("node_modules/**", "dist/**", "coverage/**") })
        outputs.upToDateWhen { !project.hasProperty("refreshWeb") }
        commandLine("node", script, "--prepare-web")
        if (edition == "appstore") args("--appstore")
        doFirst { environment("FIREOS_WEB_OUTPUT", assetsDir.get().asFile.absolutePath) }
    }
}

androidComponents.onVariants { variant ->
    val task = webTasks.getValue(requireNotNull(variant.flavorName))
    variant.sources.assets?.addGeneratedSourceDirectory(task, PrepareWeb::assetsDir)
}

dependencies {
    implementation("com.google.code.gson:gson:2.11.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
}
