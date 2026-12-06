package com.arnob.alopatra;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.print.PrintManager;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Hosts the AloPatra reader in a WebView and lends it Android's files, printing, sharing and speech. */
public class MainActivity extends Activity {
    private static final String HOST = "alopatra.local";
    private static final int PICK = 1, CREATE = 2, TREE = 3;

    private WebView web;
    private final List<String> pending = new ArrayList<String>();
    private volatile boolean ready = false;
    private String request = null;   // id of the web promise waiting for a picker
    private TextToSpeech tts;
    private boolean ttsReady = false;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportZoom(false);
        s.setTextZoom(100);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "AloNative");
        web.setWebViewClient(new Client());
        setContentView(web);
        take(getIntent());
        web.loadUrl("https://" + HOST + "/index.html");
        startSpeech();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        take(intent);
    }

    @Override protected void onDestroy() {
        if (tts != null) tts.shutdown();
        web.destroy();
        super.onDestroy();
    }

    @Override public void onBackPressed() {
        if (ready) emit("back", null);
        else super.onBackPressed();
    }

    /* ---------- incoming files ---------- */
    private void take(Intent intent) {
        if (intent == null) return;
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(intent.getAction())) uri = intent.getData();
        else if (Intent.ACTION_SEND.equals(intent.getAction())) uri = (Uri) intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (uri == null || !"content".equals(uri.getScheme())) return;
        keep(uri, intent.getFlags());
        String path = pathFor(uri);
        synchronized (pending) {
            if (ready) emit("open-path", path);
            else pending.add(path);
        }
    }

    private void keep(Uri uri, int flags) {
        int[] modes = { Intent.FLAG_GRANT_READ_URI_PERMISSION, Intent.FLAG_GRANT_WRITE_URI_PERMISSION };
        for (int mode : modes) {
            try { getContentResolver().takePersistableUriPermission(uri, mode); }
            catch (SecurityException e) { /* temporary access only */ }
        }
    }

    // A "path" is the encoded content URI followed by the readable file name
    private String pathFor(Uri uri) {
        return Uri.encode(uri.toString()) + "/" + displayName(uri).replace('/', '_').replace('\\', '_');
    }

    private Uri uriOf(String path) {
        int cut = path.indexOf('/');
        Uri uri = Uri.parse(Uri.decode(cut < 0 ? path : path.substring(0, cut)));
        if (!"content".equals(uri.getScheme())) throw new SecurityException("Only content URIs are allowed");
        return uri;
    }

    private String displayName(Uri uri) {
        Cursor c = null;
        try {
            c = getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null);
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (Exception e) {
            // fall through to a generic name
        } finally {
            if (c != null) c.close();
        }
        return "Document.pdf";
    }

    /* ---------- talking to the page ---------- */
    private void js(final String code) {
        runOnUiThread(new Runnable() {
            public void run() { web.evaluateJavascript(code, null); }
        });
    }

    private void emit(String channel, String value) {
        js("window.__alo && __alo.emit(" + JSONObject.quote(channel) + "," + (value == null ? "null" : JSONObject.quote(value)) + ")");
    }

    private void resolve(String id, JSONArray result) {
        js("window.__alo && __alo.resolve(" + JSONObject.quote(id) + "," + result.toString() + ")");
    }

    /* ---------- serving the app and opened files ---------- */
    private class Client extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri url = req.getUrl();
            if (!HOST.equals(url.getHost())) return null;
            String path = url.getPath();
            try {
                if ("/_file".equals(path)) {
                    return respond("application/pdf", getContentResolver().openInputStream(uriOf(url.getQueryParameter("p"))));
                }
                String asset = "www" + path;
                if (asset.contains("..")) throw new IOException("Bad path");
                // aapt unpacks *.gz assets, so the language data is stored with a .bin suffix
                if (asset.endsWith(".gz")) asset += ".bin";
                return respond(mime(path), getAssets().open(asset));
            } catch (Exception e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", new HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
            }
        }

        @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return true; // the app never navigates away; links go through openExternal
        }
    }

    private static WebResourceResponse respond(String type, InputStream in) {
        Map<String, String> headers = new HashMap<String, String>();
        headers.put("Cache-Control", "no-store");
        boolean text = type.startsWith("text/") || type.endsWith("json") || type.endsWith("xml");
        return new WebResourceResponse(type, text ? "utf-8" : null, 200, "OK", headers, in);
    }

    private static String mime(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".js") || path.endsWith(".mjs")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".json")) return "application/json";
        if (path.endsWith(".wasm")) return "application/wasm";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".gif")) return "image/gif";
        if (path.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    /* ---------- pickers ---------- */
    private void launch(String id, Intent intent, int code) {
        if (request != null) resolve(request, new JSONArray());
        request = id;
        try {
            startActivityForResult(intent, code);
        } catch (ActivityNotFoundException e) {
            request = null;
            resolve(id, new JSONArray());
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        String id = request;
        request = null;
        if (id == null) return;
        JSONArray out = new JSONArray();
        if (result == RESULT_OK && data != null) {
            List<Uri> uris = new ArrayList<Uri>();
            ClipData clip = data.getClipData();
            if (clip != null) for (int i = 0; i < clip.getItemCount(); i++) uris.add(clip.getItemAt(i).getUri());
            else if (data.getData() != null) uris.add(data.getData());
            for (Uri uri : uris) {
                keep(uri, data.getFlags());
                out.put(code == TREE ? Uri.encode(uri.toString()) + "/folder" : pathFor(uri));
            }
        }
        resolve(id, out);
    }

    /* ---------- speech ---------- */
    private void startSpeech() {
        tts = new TextToSpeech(this, new TextToSpeech.OnInitListener() {
            public void onInit(int status) {
                ttsReady = status == TextToSpeech.SUCCESS;
                if (!ttsReady) return;
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) { }
                    @Override public void onDone(String id) { js("window.__alo && __alo.spoken(" + JSONObject.quote(id) + ")"); }
                    @Override public void onError(String id) { onDone(id); }
                });
            }
        });
    }

    /* ---------- functions the page can call ---------- */
    private class Bridge {
        private File store() { return new File(getFilesDir(), "store.json"); }
        private File staging() { return new File(getCacheDir(), "write.tmp"); }

        @JavascriptInterface public String ready() {
            JSONArray out = new JSONArray();
            synchronized (pending) {
                ready = true;
                for (String p : pending) out.put(p);
                pending.clear();
            }
            return out.toString();
        }

        @JavascriptInterface public String storeGet() {
            try {
                InputStream in = new FileInputStream(store());
                try {
                    java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                    copy(in, bytes);
                    return bytes.toString("UTF-8");
                } finally { in.close(); }
            } catch (IOException e) {
                return "{}";
            }
        }

        @JavascriptInterface public synchronized void storeSet(String json) {
            try {
                File tmp = new File(getFilesDir(), "store.tmp");
                OutputStream out = new FileOutputStream(tmp);
                try { out.write(json.getBytes("UTF-8")); } finally { out.close(); }
                if (!tmp.renameTo(store())) tmp.delete();
            } catch (IOException e) {
                android.util.Log.e("AloPatra", "store", e);
            }
        }

        @JavascriptInterface public void pickFiles(final String id, final String mimeType, final boolean many) {
            runOnUiThread(new Runnable() {
                public void run() {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mimeType);
                    i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, many);
                    i.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    launch(id, i, PICK);
                }
            });
        }

        @JavascriptInterface public void pickFolder(final String id) {
            runOnUiThread(new Runnable() {
                public void run() { launch(id, new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), TREE); }
            });
        }

        @JavascriptInterface public void createFile(final String id, final String name, final String mimeType) {
            runOnUiThread(new Runnable() {
                public void run() {
                    Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mimeType);
                    i.putExtra(Intent.EXTRA_TITLE, name);
                    i.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    launch(id, i, CREATE);
                }
            });
        }

        // Files are written in two steps: staged in the cache, then copied over the target in one go
        @JavascriptInterface public String writeChunk(String base64, boolean first) {
            try {
                OutputStream out = new FileOutputStream(staging(), !first);
                try { out.write(Base64.decode(base64, Base64.DEFAULT)); } finally { out.close(); }
                return "";
            } catch (Exception e) {
                return String.valueOf(e.getMessage());
            }
        }

        @JavascriptInterface public String writeCommit(String path) {
            try {
                write(uriOf(path), staging());
                staging().delete();
                return "";
            } catch (Exception e) {
                return String.valueOf(e.getMessage());
            }
        }

        @JavascriptInterface public String writeInto(String folder, String name, String mimeType) {
            try {
                Uri tree = uriOf(folder);
                Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
                Uri file = DocumentsContract.createDocument(getContentResolver(), parent, mimeType, name);
                if (file == null) return "";
                write(file, staging());
                staging().delete();
                return pathFor(file);
            } catch (Exception e) {
                return "";
            }
        }

        private void write(Uri uri, File from) throws IOException {
            OutputStream out = getContentResolver().openOutputStream(uri, "wt");
            if (out == null) throw new IOException("Cannot write there");
            InputStream in = new FileInputStream(from);
            try { copy(in, out); } finally { in.close(); out.close(); }
        }

        @JavascriptInterface public boolean exists(String path) {
            try {
                InputStream in = getContentResolver().openInputStream(uriOf(path));
                if (in != null) in.close();
                return in != null;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface public void openExternal(String url) {
            if (!url.startsWith("https:") && !url.startsWith("http:") && !url.startsWith("mailto:")) return;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (ActivityNotFoundException e) {
                android.util.Log.w("AloPatra", "No app for link");
            }
        }

        @JavascriptInterface public void copyText(final String text) {
            runOnUiThread(new Runnable() {
                public void run() {
                    ClipboardManager c = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                    c.setPrimaryClip(ClipData.newPlainText("AloPatra", text));
                }
            });
        }

        private File staged(String folder, String name) throws IOException {
            File dir = new File(getCacheDir(), folder);
            dir.mkdirs();
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) f.delete();
            File target = new File(dir, name.replace('/', '_').replace('\\', '_'));
            if (!staging().renameTo(target)) throw new IOException("Could not prepare the file");
            return target;
        }

        @JavascriptInterface public void shareStaged(String name) {
            try {
                File f = staged("share", name.startsWith(".") ? "Document.pdf" : name);
                Uri uri = Uri.parse("content://com.arnob.alopatra.share/" + Uri.encode(f.getName()));
                final Intent send = new Intent(Intent.ACTION_SEND).setType("application/pdf").putExtra(Intent.EXTRA_STREAM, uri);
                send.setClipData(ClipData.newRawUri(f.getName(), uri));
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(new Runnable() {
                    public void run() { startActivity(Intent.createChooser(send, "Share PDF")); }
                });
            } catch (IOException e) {
                android.util.Log.e("AloPatra", "share", e);
            }
        }

        @JavascriptInterface public void printStaged(final String name) {
            try {
                final File f = staged("print", "print.pdf");
                runOnUiThread(new Runnable() {
                    public void run() {
                        PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                        pm.print(name, new FileAdapter(f, name), null);
                    }
                });
            } catch (IOException e) {
                android.util.Log.e("AloPatra", "print", e);
            }
        }

        @JavascriptInterface public void bars(final String color, final boolean darkIcons) {
            runOnUiThread(new Runnable() {
                public void run() {
                    Window w = getWindow();
                    int c = Color.parseColor(color);
                    w.setStatusBarColor(c);
                    w.setNavigationBarColor(c);
                    // 0x2000 = light status bar, 0x10 = light navigation bar
                    View v = w.getDecorView();
                    int flags = v.getSystemUiVisibility() & ~(0x2000 | 0x10);
                    v.setSystemUiVisibility(darkIcons ? flags | 0x2000 | 0x10 : flags);
                }
            });
        }

        @JavascriptInterface public void fullscreen(final boolean on) {
            runOnUiThread(new Runnable() {
                public void run() {
                    View v = getWindow().getDecorView();
                    int hide = View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
                    int flags = v.getSystemUiVisibility();
                    v.setSystemUiVisibility(on ? flags | hide : flags & ~hide);
                    emit("fullscreen", on ? "1" : "");
                }
            });
        }

        @JavascriptInterface public String voices() {
            JSONArray out = new JSONArray();
            try {
                if (ttsReady) for (Voice v : tts.getVoices()) {
                    if (!v.isNetworkConnectionRequired()) out.put(v.getName());
                }
            } catch (Exception e) {
                android.util.Log.w("AloPatra", "voices", e);
            }
            return out.toString();
        }

        @JavascriptInterface public boolean speak(String id, String text, float rate, String voice) {
            if (!ttsReady) return false;
            tts.setSpeechRate(rate);
            if (voice.length() > 0) for (Voice v : tts.getVoices()) if (v.getName().equals(voice)) tts.setVoice(v);
            return tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.SUCCESS;
        }

        @JavascriptInterface public void stopSpeaking() {
            if (ttsReady) tts.stop();
        }

        @JavascriptInterface public void close() {
            runOnUiThread(new Runnable() {
                public void run() { moveTaskToBack(true); }
            });
        }
    }

    private static class FileAdapter extends PrintDocumentAdapter {
        private final File file;
        private final String name;

        FileAdapter(File file, String name) { this.file = file; this.name = name; }

        @Override public void onLayout(PrintAttributes before, PrintAttributes after, CancellationSignal cancel, LayoutResultCallback callback, Bundle extras) {
            if (cancel.isCanceled()) { callback.onLayoutCancelled(); return; }
            callback.onLayoutFinished(new PrintDocumentInfo.Builder(name).setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).build(), !after.equals(before));
        }

        @Override public void onWrite(PageRange[] pages, ParcelFileDescriptor target, CancellationSignal cancel, WriteResultCallback callback) {
            try {
                InputStream in = new FileInputStream(file);
                OutputStream out = new FileOutputStream(target.getFileDescriptor());
                try { copy(in, out); } finally { in.close(); out.close(); }
                callback.onWriteFinished(new PageRange[] { PageRange.ALL_PAGES });
            } catch (IOException e) {
                callback.onWriteFailed(e.getMessage());
            }
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[65536];
        for (int n; (n = in.read(buffer)) > 0;) out.write(buffer, 0, n);
    }
}
