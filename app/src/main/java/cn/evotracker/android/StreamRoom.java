package cn.evotracker.android;

import android.net.Uri;

record StreamRoom(Platform platform, String id) {
    enum Platform {
        bilibili("live.bilibili.com", "www.bilibili.com", "/blackboard/live/live-mobile-playerV3.html",
                "Bilibili", "B站", "[0-9]{1,24}"),
        douyu("www.douyu.com", "m.douyu.com", "/", "Douyu", "斗鱼", "[0-9]{1,24}"),
        douyin("live.douyin.com", "live.douyin.com", "/", "Douyin", "抖音", "[A-Za-z0-9_]{1,24}"),
        huya("www.huya.com", "m.huya.com", "/", "Huya", "虎牙", "[0-9]{1,24}"),
        twitch("www.twitch.tv", "m.twitch.tv", "/", "Twitch", "Twitch", "[A-Za-z0-9_]{1,25}");

        final String host;
        final String playerHost;
        final String playerPath;
        final String en;
        final String zh;
        final String pattern;

        Platform(String host, String playerHost, String playerPath, String en, String zh, String pattern) {
            this.host = host;
            this.playerHost = playerHost;
            this.playerPath = playerPath;
            this.en = en;
            this.zh = zh;
            this.pattern = pattern;
        }
    }

    static StreamRoom from(String platform, String id) {
        if (platform == null || id == null || id.length() > 25) return null;
        try {
            Platform value = Platform.valueOf(platform);
            return id.matches(value.pattern) ? new StreamRoom(value, id) : null;
        } catch (IllegalArgumentException error) {
            return null;
        }
    }

    Uri externalUri() {
        return Uri.parse("https://" + platform.host + "/" + id);
    }

    Uri playerUri() {
        String base = "https://" + platform.playerHost + platform.playerPath;
        if (platform == Platform.bilibili) return Uri.parse(base + "?roomId=" + id + "&danmaku=1");
        return Uri.parse(base + id);
    }

    boolean allowsNavigation(Uri target) {
        String host = target.getHost();
        // The official mobile Douyin site redirects viewers to its mobile room page.
        boolean mobileDouyin = platform == Platform.douyin && "webcast.amemv.com".equals(host)
                && target.getPath() != null && target.getPath().startsWith("/douyin/webcast/reflow/");
        return "https".equals(target.getScheme()) && target.getUserInfo() == null
                && (target.getPort() == -1 || target.getPort() == 443)
                && (platform.host.equals(host) || platform.playerHost.equals(host) || mobileDouyin);
    }
}
