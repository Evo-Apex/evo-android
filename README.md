# EVO Android

Android 在 `client/` 维护自己的页面、组件和资源，起点为派圈助手 [main 的固定提交](https://github.com/Evo-Apex/paiquan-miniprogram/tree/948a217fd98cc287eee0238a39942c0426a3ee98)。Gradle 将这些页面打包给 Android WebView。桌面和首页图标使用 Evo 主仓库 `assets/icon/` 里的蓝黑标志。

## 构建

需要 Node.js 22 或更高、JDK 17、Android SDK Platform 36。调试包支持 Android 9 及以上。

```powershell
.\gradlew.bat :app:assembleDebug :app:lintDebug
```

输出 APK 在 `app/build/outputs/apk/debug/app-debug.apk`。传到手机后从文件管理器安装，或用 `adb install -r app/build/outputs/apk/debug/app-debug.apk` 覆盖调试包。

## 导入战绩

1. 让电脑和手机连到同一个路由器，在电脑版 Evo 的设置页点「传到手机」。
2. 在 App 的「我的」点「扫码导入」，允许相机访问后扫电脑屏幕上的二维码。App 接收后会显示新增、已有和跳过的局数。
3. 在「战绩 → 我的战绩」查看总览、单局详情、排位走势和待确认记录。

扫码传输在局域网内通过 HTTPS 完成。二维码三分钟内可用，发送成功后失效。没有可用的局域网时，可以从电脑版 Evo「导出全部 CSV」，再用 App 的「导入 CSV」选取文件。

战绩导入和查看在手机本地完成。重复导入同一份导出不会增加局数。该格式包含对局表字段，队友、截图、录像和大厅读数需要其他来源。地图轮换和 PC 猎杀线继续使用 Evo 公开接口，小游戏使用随包资源。

## 看直播

打开「比赛 → 看直播」，选择赛事，再点主舞台或战队里的选手。B 站使用官方移动端播放器，斗鱼、抖音、虎牙和 Twitch 使用各自的直播网页。它们都在 App 的观看页打开。平台控制播放权限和清晰度，遇到播放限制可点顶部的「在平台打开」。赛程按手机时区显示，直播状态以平台页面为准。

直播页读取与电脑版 Evo 相同的公开赛程，支持香港备用线路。赛事资料和历史赛果页面沿用随包快照。
