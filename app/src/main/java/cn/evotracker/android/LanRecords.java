package cn.evotracker.android;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Proxy;
import java.net.URL;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.regex.Pattern;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

final class LanRecords {
    private static final Pattern CODE = Pattern.compile(
            "evo-transfer:1:([0-9]{1,3}(?:\\.[0-9]{1,3}){3}):([0-9]{1,5}):([0-9a-f]{64}):([A-Za-z0-9_-]{32})");

    private LanRecords() {}

    static byte[] fetch(String code, int limit) throws IOException, GeneralSecurityException {
        if (code == null || code.length() > 140) throw new IllegalArgumentException();
        var parts = CODE.matcher(code);
        if (!parts.matches()) throw new IllegalArgumentException();
        String ip = parts.group(1);
        int port = Integer.parseInt(parts.group(2));
        if (port == 0 || port > 65535 || !privateAddress(ip)) throw new IllegalArgumentException();
        var certPin = parts.group(3);
        byte[] expected = new byte[32];
        for (int i = 0; i < expected.length; i++) {
            expected[i] = (byte) Integer.parseInt(certPin.substring(i * 2, i * 2 + 2), 16);
        }
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[]{new PinnedCertificate(expected)}, null);
        var url = new URL("https", ip, port, "/records.csv");
        var connection = (HttpsURLConnection) url.openConnection(Proxy.NO_PROXY);
        try {
            connection.setSSLSocketFactory(tls.getSocketFactory());
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(10000);
            connection.setRequestProperty("Authorization", "Bearer " + parts.group(4));
            connection.setRequestProperty("Accept-Encoding", "identity");
            int status = connection.getResponseCode();
            if (status == 404 || status == 410) throw new IOException("expired");
            if (status != 200 || !"text/csv".equals(connection.getContentType())) throw new IOException("network");
            long length = connection.getContentLengthLong();
            if (length > limit) throw new IOException("too_large");
            try (var input = connection.getInputStream()) {
                byte[] output = read(input, limit);
                if (length != output.length) throw new IOException("network");
                return output;
            }
        } finally {
            connection.disconnect();
        }
    }

    static byte[] read(InputStream input, int limit) throws IOException {
        try (var output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (output.size() + count > limit) throw new IOException("too_large");
                output.write(buffer, 0, count);
            }
            return output.toByteArray();
        }
    }

    private static boolean privateAddress(String ip) {
        String[] octets = ip.split("\\.");
        int[] numbers = Arrays.stream(octets).mapToInt(Integer::parseInt).toArray();
        for (int i = 0; i < numbers.length; i++) {
            if (numbers[i] > 255 || !Integer.toString(numbers[i]).equals(octets[i])) return false;
        }
        return numbers[0] == 10
                || (numbers[0] == 172 && numbers[1] >= 16 && numbers[1] <= 31)
                || (numbers[0] == 192 && numbers[1] == 168);
    }

    private static final class PinnedCertificate implements X509TrustManager {
        private final byte[] expected;

        PinnedCertificate(byte[] expected) {
            this.expected = expected;
        }

        @Override
        public X509Certificate[] getAcceptedIssuers() {
            return new X509Certificate[0];
        }

        @Override
        public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            throw new CertificateException("Unexpected client certificate");
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            if (chain == null || chain.length != 1) throw new CertificateException("Unexpected certificate chain");
            try {
                byte[] actual = MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded());
                if (!MessageDigest.isEqual(expected, actual)) throw new CertificateException("Wrong Evo certificate");
            } catch (GeneralSecurityException error) {
                throw new CertificateException(error);
            }
        }
    }
}
