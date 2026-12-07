package cn.evotracker.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;

final class EvoAccount {
    private static final String PRIMARY = "account.evotracker.cn";
    private static final String RELAY = "account.cnevo.cn";
    private static final String KEY = "evo-account-session";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final int MAX_REPLY = 512 * 1024;
    private final SharedPreferences preferences;
    private boolean relayFirst;

    EvoAccount(Context context) {
        preferences = context.getSharedPreferences("evo-account", Context.MODE_PRIVATE);
    }

    synchronized JSONObject run(String action, String input) throws IOException, JSONException, GeneralSecurityException {
        if (input.length() > 1024) return error("bad_request");
        JSONObject args = new JSONObject(input);
        JSONObject session = session();
        return switch (action) {
            case "status" -> new JSONObject().put("ok", true)
                    .put("account", session == null ? JSONObject.NULL : session.getJSONObject("account"));
            case "code" -> request("POST", "/v1/code", email(args), null);
            case "login" -> {
                String code = args.optString("code").trim();
                if (!code.matches("[0-9]{6}")) yield error("bad_code");
                String device = preferences.getString("device", null);
                if (device == null) {
                    device = UUID.randomUUID().toString().replace("-", "");
                    if (!preferences.edit().putString("device", device).commit()) throw new IOException("device");
                }
                JSONObject result = request("POST", "/v1/login", email(args).put("code", code)
                        .put("device", device).put("scope", "android").put("label", "EVO Android"), null);
                if (!result.optBoolean("ok")) yield result;
                if (!"android".equals(result.optString("scope"))) yield error("unavailable");
                JSONObject user = result.getJSONObject("account");
                if (!user.getString("id").matches("[0-9a-f]{32}") ||
                        !result.getString("token").matches("[A-Za-z0-9_-]{43}")) throw new JSONException("account");
                save(result);
                yield new JSONObject().put("ok", true).put("account", user);
            }
            case "pull" -> {
                if (session == null) yield error("signed_out");
                if (!session.getJSONObject("account").getString("id").equals(args.optString("account"))) {
                    yield error("signed_out");
                }
                long after = args.optLong("after", -1);
                if (after < 0 || after > 9007199254740991L) yield error("bad_request");
                JSONObject result = request("GET", "/v1/matches?after=" + after, null, session.getString("token"));
                if ("signed_out".equals(result.optString("error"))) forget();
                yield result;
            }
            case "logout" -> {
                forget();
                if (session != null) {
                    try {
                        request("POST", "/v1/logout", new JSONObject(), session.getString("token"));
                    } catch (IOException | JSONException ignored) {
                        // Local sign-out should also work offline.
                    }
                }
                yield new JSONObject().put("ok", true);
            }
            default -> error("bad_request");
        };
    }

    private static JSONObject email(JSONObject args) throws JSONException {
        String email = args.optString("email").trim();
        if (email.isEmpty() || email.length() > 254) throw new JSONException("email");
        return new JSONObject().put("email", email);
    }

    private JSONObject request(String method, String path, JSONObject body, String token) throws IOException, JSONException {
        String first = relayFirst ? RELAY : PRIMARY;
        String second = relayFirst ? PRIMARY : RELAY;
        try {
            return connect(first, method, path, body, token);
        } catch (IOException unavailable) {
            JSONObject response = connect(second, method, path, body, token);
            relayFirst = !relayFirst;
            return response;
        }
    }

    private static JSONObject connect(String host, String method, String path, JSONObject body, String token)
            throws IOException, JSONException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL("https://" + host + path).openConnection();
        try {
            connection.setRequestMethod(method);
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(10000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Accept", "application/json");
            if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setFixedLengthStreamingMode(bytes.length);
                try (var out = connection.getOutputStream()) { out.write(bytes); }
            }
            int status = connection.getResponseCode();
            if (status == 401) return error("signed_out");
            if (status == 404) return error("unavailable");
            if (status >= 300 && status < 400 || status >= 500) throw new IOException("HTTP " + status);
            try (var input = status >= 400 ? connection.getErrorStream() : connection.getInputStream()) {
                if (input == null) return error("unavailable");
                return new JSONObject(new String(LanRecords.read(input, MAX_REPLY), StandardCharsets.UTF_8));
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

    private JSONObject session() throws IOException {
        String value = preferences.getString("session", null);
        if (value == null) return null;
        try {
            String[] parts = value.split("\\.", 2);
            if (parts.length != 2) throw new IllegalArgumentException("session");
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
            return new JSONObject(new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
        } catch (GeneralSecurityException | IllegalArgumentException | JSONException expired) {
            forget();
            return null;
        }
    }

    private void save(JSONObject session) throws GeneralSecurityException, IOException {
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, key());
        String iv = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP);
        String encrypted = Base64.encodeToString(cipher.doFinal(session.toString().getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        if (!preferences.edit().putString("session", iv + "." + encrypted).commit()) throw new IOException("session");
    }

    private void forget() throws IOException {
        if (!preferences.edit().remove("session").commit()) throw new IOException("session");
    }

    static JSONObject error(String code) throws JSONException {
        return new JSONObject().put("ok", false).put("error", code);
    }
}
