package com.finora.app;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * M18: receives PDFs/photos shared to FINORA from other apps (system share sheet).
 * Each file is copied to the app's cache folder; the web layer reads it with takeSharedFiles()
 * and sends it to OCR like any other upload. The user's original file is never touched.
 */
@CapacitorPlugin(name = "ShareReceiver")
public class ShareReceiverPlugin extends Plugin {

    private static final long MAX_AGE_MS = 24L * 60 * 60 * 1000;
    private final List<JSObject> pending = new ArrayList<>();

    @Override
    public void load() {
        cleanOldFiles();
        collect(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (collect(intent)) {
            notifyListeners("shared", new JSObject(), true);
        }
    }

    @PluginMethod
    public void takeSharedFiles(PluginCall call) {
        JSArray files = new JSArray();
        synchronized (pending) {
            for (JSObject f : pending) files.put(f);
            pending.clear();
        }
        JSObject result = new JSObject();
        result.put("files", files);
        call.resolve(result);
    }

    @SuppressWarnings("deprecation")
    private boolean collect(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null) uris.add(uri);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) uris.addAll(list);
        }
        if (uris.isEmpty()) return false;
        int added = 0;
        for (Uri uri : uris) {
            JSObject f = copyToCache(uri);
            if (f != null) {
                synchronized (pending) {
                    pending.add(f);
                }
                added++;
            }
        }
        // read once: a later activity restart must not send the same files again
        intent.setAction(Intent.ACTION_MAIN);
        intent.removeExtra(Intent.EXTRA_STREAM);
        return added > 0;
    }

    private JSObject copyToCache(Uri uri) {
        ContentResolver resolver = getContext().getContentResolver();
        String name = "shared";
        try (Cursor c = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) name = c.getString(0);
        } catch (Exception ignored) {
            // keep the default name
        }
        name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        File dir = new File(getContext().getCacheDir(), "shared");
        if (!dir.exists() && !dir.mkdirs()) return null;
        File out = new File(dir, System.currentTimeMillis() + "-" + name);
        try (InputStream in = resolver.openInputStream(uri); OutputStream os = new FileOutputStream(out)) {
            if (in == null) return null;
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
        } catch (Exception e) {
            return null;
        }
        JSObject f = new JSObject();
        f.put("name", name);
        f.put("mimeType", resolver.getType(uri));
        f.put("path", out.getAbsolutePath());
        return f;
    }

    private void cleanOldFiles() {
        File[] files = new File(getContext().getCacheDir(), "shared").listFiles();
        if (files == null) return;
        long now = System.currentTimeMillis();
        for (File f : files) {
            if (now - f.lastModified() > MAX_AGE_MS) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }
}
