# EVO Android

Android 在 `client/` 维护自己的页面、组件和资源，起点为派圈助手 [main 的固定提交](https://github.com/Evo-Apex/paiquan-miniprogram/tree/948a217fd98cc287eee0238a39942c0426a3ee98)。Gradle 将这些页面打包给 Android WebView。桌面和首页图标使用 Evo 主仓库 `assets/icon/` 里的蓝黑标志。

界面功能图标集中在 [`icons.svg`](app/src/main/assets/icons.svg)。新增图标使用 24×24 网格，以单个填充轮廓表示，通过 `currentColor` 适配主题。通用图标来自 Siemens iX，分发时保留相邻的 MIT 许可证。 [设计规范](https://ix.siemens.io/version-alpha/docs/icons/design-new-icons/)

## 构建

需要 Node.js 22 或更高、JDK 17、Android SDK Platform 36。调试包支持 Android 9 及以上。

```powershell
.\gradlew.bat :app:assembleDebug :app:lintDebug
```

输出 APK 在 `app/build/outputs/apk/debug/app-debug.apk`。传到手机后从文件管理器安装，或用 `adb install -r app/build/outputs/apk/debug/app-debug.apk` 覆盖调试包。

发布时直接上传 Gradle 生成的 APK，或复制后重命名。用 Gradle 重新构建每次源码改动，避免解包后重新压缩。Android 要求安装包中的 `resources.arsc` 保持未压缩并按 4 字节对齐。发布前用上一版覆盖安装，确认桌面能显示 EVO 图标并正常启动。

## 导入战绩

电脑 Evo 的账户页开启「手机战绩同步」后，在 Android 的「我的」用同一邮箱登录。App 启动和在前台时自动接收云端对局变更，退出 Evo 账户会清掉云端战绩的本地缓存。另可在电脑版「设置 → 数据与隐私 → 传到手机」选择「配对自动同步」，手机扫一次配对码后，电脑检测到新战绩或修改时会经同一局域网发送增量；App 回到前台并连上这台电脑所在的网络后自动补齐。配对密钥和同步游标由 Android Keystore 加密保存，解除配对可在电脑上操作。局域网同步无需 EVO 账户或微信小程序。

1. 让电脑和手机连到同一个路由器，在电脑版 Evo 的设置页点「传到手机」。
2. 在 App 的「我的」点「扫码导入」，允许相机访问后扫电脑屏幕上的二维码。App 接收后会显示新增、已有和跳过的局数。
3. 在「战绩 → 我的战绩」查看总览、单局详情、排位走势和待确认记录。

扫码传输在局域网内通过 HTTPS 完成。二维码三分钟内可用，发送成功后失效。没有可用的局域网时，可以从电脑版 Evo「导出全部 CSV」，再用 App 的「导入 CSV」选取文件。

战绩导入和查看在手机本地完成。重复导入同一份导出不会增加局数。CSV 格式只包含对局表字段，队友、截图、录像和大厅读数需要其他来源。局域网配对同步会额外传送队友数据，并使用桌面端账号对照关系合并改名和 OCR 空格差异。地图轮换和 PC 猎杀线继续使用 Evo 公开接口，小游戏使用随包资源。

## 比赛

在「比赛」查看随包提供的 ALGS 赛季资料、赛程、战队和历史赛果。
