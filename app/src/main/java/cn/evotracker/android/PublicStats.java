package cn.evotracker.android;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

final class PublicStats {
    private static final String PRIMARY_HOST = "stats.evotracker.cn";
    private static final String RELAY_HOST = "stats.cnevo.cn";

    private PublicStats() { }

    static JSONObject fetch(String endpoint) throws IOException, JSONException {
        try {
            return read(PRIMARY_HOST, endpoint);
        } catch (IOException | JSONException primaryError) {
            try {
                return read(RELAY_HOST, endpoint);
            } catch (IOException | JSONException relayError) {
                relayError.addSuppressed(primaryError);
                throw relayError;
            }
        }
    }

    private static JSONObject read(String host, String endpoint) throws IOException, JSONException {
        HttpURLConnection connection = (HttpURLConnection)
                new URL("https://" + host + "/v1/" + endpoint).openConnection();
        connection.setConnectTimeout(5000);
        connection.setReadTimeout(5000);
        connection.setInstanceFollowRedirects(false);
        connection.setRequestProperty("Accept", "application/json");
        try {
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) throw new IOException("HTTP " + status);
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                    connection.getInputStream(), StandardCharsets.UTF_8))) {
                StringBuilder body = new StringBuilder();
                char[] buffer = new char[4096];
                for (int read; (read = reader.read(buffer)) != -1; ) {
                    if (body.length() + read > 1_000_000) throw new IOException("Response too large");
                    body.append(buffer, 0, read);
                }
                JSONObject data = new JSONObject(body.toString());
                if (data.optInt("v") != 1) throw new JSONException("Unexpected response version");
                return data;
            }
        } finally {
            connection.disconnect();
        }
    }
}
