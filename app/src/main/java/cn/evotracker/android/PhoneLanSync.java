package cn.evotracker.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

final class PhoneLanSync {
    private static final String PREFS = "evo-phone-lan";
    private static final String KEY = "evo-phone-lan-state";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private final SharedPreferences preferences;

    PhoneLanSync(Context context) {
        preferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    synchronized JSONObject pair(String code) throws IOException, GeneralSecurityException, JSONException {
        String[] parts = code.split(":", -1);
        if (parts.length != 6 || !parts[0].equals("evo-sync") || !parts[1].equals("2")
                || !parts[5].matches("[A-Za-z0-9_-]{32}")) throw new IllegalArgumentException();
        if (!LanRecords.privateAddress(parts[2])) throw new IllegalArgumentException();
        int port = Integer.parseInt(parts[3]);
        if (port < 1 || port > 65535 || !parts[4].matches("[0-9a-f]{64}")) throw new IllegalArgumentException();
        String device = UUID.randomUUID().toString().replace("-", "");
        String secret = UUID.randomUUID().toString().replace("-", "");
        String base = "https://" + parts[2] + ":" + port;
        request(base + "/pair", parts[4], "Bearer " + parts[5], device, secret, null);
        JSONObject state = new JSONObject().put("host", parts[2]).put("port", port).put("pin", parts[4])
                .put("device", device).put("secret", secret).put("cursor", JSONObject.NULL);
        save(state);
        return state;
    }

    synchronized JSONObject state() throws IOException, GeneralSecurityException, JSONException {
        String saved = preferences.getString("state", null);
        if (saved == null) return null;
        try {
            String[] parts = saved.split("\\.", 2);
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128,
                    Base64.decode(parts[0], Base64.NO_WRAP)));
            return new JSONObject(new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)),
                    StandardCharsets.UTF_8));
        } catch (GeneralSecurityException | JSONException | IllegalArgumentException invalid) {
            forget();
            return null;
        }
    }

    synchronized void save(JSONObject state) throws GeneralSecurityException, IOException {
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, key());
        String iv = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP);
        String data = Base64.encodeToString(cipher.doFinal(state.toString().getBytes(StandardCharsets.UTF_8)),
                Base64.NO_WRAP);
        if (!preferences.edit().putString("state", iv + "." + data).commit()) throw new IOException("state");
    }

    synchronized void forget() throws IOException {
        if (!preferences.edit().remove("state").commit()) throw new IOException("state");
    }

    JSONObject changes(JSONObject state) throws IOException, GeneralSecurityException, JSONException {
        String cursor = state.isNull("cursor") ? "" : state.getString("epoch") + ":" + state.getLong("cursor");
        String base = "https://" + state.getString("host") + ":" + state.getInt("port");
        try {
            JSONObject update = request(base + "/changes", state.getString("pin"), "Bearer " + state.getString("secret"),
                    state.getString("device"), null, cursor);
            if (update.optBoolean("empty")) return update;
            int schema = update.optInt("schema", 1);
            int known = state.optInt("sync_schema", 0);
            if (known != schema) {
                boolean hasCursor = !state.isNull("cursor");
                state.put("sync_schema", schema);
                if (hasCursor) {
                    state.put("cursor", JSONObject.NULL).remove("epoch");
                    save(state);
                    return request(base + "/changes", state.getString("pin"), "Bearer " + state.getString("secret"),
                            state.getString("device"), null, "");
                }
                save(state);
            }
            return update;
        } catch (IOException error) {
            if (error.getMessage().equals("unpaired")) {
                forget();
                throw error;
            }
            if (error.getMessage().equals("expired")) {
                state.put("cursor", JSONObject.NULL).remove("epoch");
                return request(base + "/changes", state.getString("pin"), "Bearer " + state.getString("secret"),
                        state.getString("device"), null, "");
            }
            throw error;
        }
    }

    private static JSONObject request(String url, String pin, String authorization, String device,
                                      String pairSecret, String cursor)
            throws IOException, GeneralSecurityException, JSONException {
        byte[] expected = new byte[32];
        for (int i = 0; i < expected.length; i++) {
            expected[i] = (byte) Integer.parseInt(pin.substring(i * 2, i * 2 + 2), 16);
        }
        var tls = javax.net.ssl.SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[]{new Pin(expected)}, null);
        var connection = (HttpsURLConnection) new URL(url).openConnection(Proxy.NO_PROXY);
        try {
            connection.setSSLSocketFactory(tls.getSocketFactory());
            connection.setHostnameVerifier((hostname, session) -> true);
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(35000);
            connection.setRequestProperty("Authorization", authorization);
            connection.setRequestProperty("X-Evo-Device", device);
            if (pairSecret != null) connection.setRequestProperty("X-Evo-Pair", pairSecret);
            if (cursor != null) connection.setRequestProperty("X-Evo-Cursor", cursor);
            int status = connection.getResponseCode();
            if (status == 204) return new JSONObject().put("empty", true);
            if (status == 410) throw new IOException(pairSecret == null ? "unpaired" : "expired");
            if (status != 200) throw new IOException("unavailable");
            try (var input = connection.getInputStream()) {
                return new JSONObject(new String(LanRecords.read(input, 1024 * 1024), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }

    private SecretKey key() throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.getKey(KEY, null) instanceof SecretKey secret) return secret;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private static final class Pin implements X509TrustManager {
        private final byte[] expected;
        Pin(byte[] expected) { this.expected = expected; }
        public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            throw new CertificateException();
        }
        public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            if (chain == null || chain.length != 1) throw new CertificateException();
            try {
                if (!MessageDigest.isEqual(expected, MessageDigest.getInstance("SHA-256")
                        .digest(chain[0].getEncoded()))) throw new CertificateException();
            } catch (GeneralSecurityException error) {
                throw new CertificateException(error);
            }
        }
    }
}
