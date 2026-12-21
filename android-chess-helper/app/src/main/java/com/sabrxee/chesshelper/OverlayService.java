package com.sabrxee.chesshelper;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import android.graphics.Bitmap;
import java.nio.ByteBuffer;

public class OverlayService extends Service {
    WindowManager wm;
    MediaProjection mp;
    VirtualDisplay vd;
    ImageReader ir;
    Image latest;
    int W, H;
    volatile int frames;
    LinearLayout panel;
    TextView result, handle;
    Button colorBtn;
    HighlightView hl;
    boolean userWhite = true;
    BoardReader.Templates tpl;
    Stockfish sf;
    int[] prevB; int castleMem = -1;
    final Handler ui = new Handler(Looper.getMainLooper());
    WindowManager.LayoutParams plp;

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent in, int f, int id) {
        if (in == null || mp != null) return START_NOT_STICKY;
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("c", "Chess Helper", NotificationManager.IMPORTANCE_LOW));
        Notification n = new Notification.Builder(this, "c").setContentTitle("Chess Helper running")
                .setSmallIcon(android.R.drawable.ic_menu_view).build();
        startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        try {
            tpl = BoardReader.Templates.load(getAssets().open("templates.txt"));
        } catch (Exception e) { stopSelf(); return START_NOT_STICKY; }
        new Thread(() -> sf = Stockfish.start(getApplicationInfo().nativeLibraryDir + "/libstockfish.so")).start();
        userWhite = getSharedPreferences("p", 0).getBoolean("white", true);
        MediaProjectionManager m = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
        mp = m.getMediaProjection(in.getIntExtra("rc", 0), in.getParcelableExtra("data"));
        mp.registerCallback(new MediaProjection.Callback() {
            @Override public void onStop() { ui.post(() -> stopSelf()); }
        }, ui);
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        DisplayMetrics dm = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(dm);
        W = dm.widthPixels; H = dm.heightPixels;
        ir = ImageReader.newInstance(W, H, PixelFormat.RGBA_8888, 3);
        ir.setOnImageAvailableListener(r -> {
            Image im = r.acquireLatestImage();
            if (im == null) return;
            synchronized (this) { if (latest != null) latest.close(); latest = im; frames++; }
        }, ui);
        vd = mp.createVirtualDisplay("cap", W, H, dm.densityDpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                ir.getSurface(), null, null);
        buildUi();
        return START_NOT_STICKY;
    }

    int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density); }

    void buildUi() {
        hl = new HighlightView(this);
        WindowManager.LayoutParams hp = new WindowManager.LayoutParams(-1, -1,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        hp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        wm.addView(hl, hp);

        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(0xE6202020);
        panel.setPadding(dp(8), dp(4), dp(8), dp(8));
        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        handle = new TextView(this);
        handle.setText("≡ drag  ");
        handle.setTextColor(Color.LTGRAY);
        Button close = new Button(this);
        close.setText("✕");
        close.setOnClickListener(v -> stopSelf());
        top.addView(handle);
        top.addView(close);
        panel.addView(top);
        Button go = new Button(this);
        go.setText("Best move");
        go.setOnClickListener(v -> analyze());
        panel.addView(go);
        colorBtn = new Button(this);
        colorBtn.setText(userWhite ? "I'm: White" : "I'm: Black");
        colorBtn.setOnClickListener(v -> {
            userWhite = !userWhite;
            colorBtn.setText(userWhite ? "I'm: White" : "I'm: Black");
            getSharedPreferences("p", 0).edit().putBoolean("white", userWhite).apply();
        });
        panel.addView(colorBtn);
        result = new TextView(this);
        result.setTextColor(Color.WHITE);
        result.setTextSize(16);
        result.setMaxWidth(dp(260)); result.setTextSize(13);
        panel.addView(result);

        plp = new WindowManager.LayoutParams(-2, -2, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        plp.gravity = Gravity.TOP | Gravity.START;
        plp.x = dp(8); plp.y = dp(120);
        wm.addView(panel, plp);
        handle.setOnTouchListener(new View.OnTouchListener() {
            int sx, sy; float tx, ty;
            @Override public boolean onTouch(View v, MotionEvent e) {
                switch (e.getAction()) {
                    case MotionEvent.ACTION_DOWN: sx = plp.x; sy = plp.y; tx = e.getRawX(); ty = e.getRawY(); return true;
                    case MotionEvent.ACTION_MOVE:
                        plp.x = sx + (int) (e.getRawX() - tx); plp.y = sy + (int) (e.getRawY() - ty);
                        wm.updateViewLayout(panel, plp); return true;
                }
                return false;
            }
        });
    }

    int pxW;
    void analyze() {
        result.setText("Thinking…");
        panel.setVisibility(View.INVISIBLE);
        hl.clear();
        afterFreshFrame(() -> {
            int[] px = null;
            synchronized (this) {
                if (latest != null) {
                    Image.Plane pl = latest.getPlanes()[0];
                    ByteBuffer bb = pl.getBuffer();
                    int rs = pl.getRowStride(), ps = pl.getPixelStride();
                    int pw = rs / ps;
                    Bitmap bm = Bitmap.createBitmap(pw, H, Bitmap.Config.ARGB_8888);
                    bb.rewind();
                    bm.copyPixelsFromBuffer(bb);
                    px = new int[pw * H];
                    bm.getPixels(px, 0, pw, 0, 0, pw, H);
                    bm.recycle();
                    pxW = pw;
                }
            }
            panel.setVisibility(View.VISIBLE);
            if (px == null) { result.setText("No screen image yet, try again."); return; }
            final int[] fp = px; final int fw = pxW;
            final boolean white = userWhite;
            new Thread(() -> {
                String msg; int[] hlm = null; BoardReader.Scan sc = null;
                try {
                    sc = BoardReader.scan(fp, fw, H);
                    if (sc.error != null) msg = sc.error;
                    else {
                        Engine.Pos p = new Engine.Pos();
                        p.b = BoardReader.toBoard(sc, tpl, white);
                        p.wtm = white;
                        int wk = 0, bk = 0;
                        for (int v : p.b) { if (v == Engine.K) wk++; if (v == -Engine.K) bk++; }
                        if (wk != 1 || bk != 1) msg = "Couldn't read the board properly (kings: " + wk + "/" + bk + "). Make sure no menu or arrow covers it.";
                        else if (Engine.inCheck(p, !white)) msg = "Couldn't read the board reliably (a piece is probably hidden under an arrow). Turn off Chess.com hints/arrows and tap again.";
                        else {
                            int c = 0;
                            if (p.b[4] == Engine.K && p.b[7] == Engine.R) c |= 1;
                            if (p.b[4] == Engine.K && p.b[0] == Engine.R) c |= 2;
                            if (p.b[60] == -Engine.K && p.b[63] == -Engine.R) c |= 4;
                            if (p.b[60] == -Engine.K && p.b[56] == -Engine.R) c |= 8;
                            int cnt = 0; for (int v : p.b) if (v != 0) cnt++;
                            int pc = 0; if (prevB != null) for (int v : prevB) if (v != 0) pc++;
                            // memory: new game (more pieces than before) resets; rights only ever shrink
                            if (prevB == null || cnt > pc) castleMem = c; else castleMem &= c;
                            p.castle = castleMem;
                            // en passant: opponent pawn just double-stepped since last read
                            p.ep = -1;
                            if (prevB != null) for (int f = 0; f < 8; f++) {
                                if (white && prevB[48 + f] == -Engine.P && p.b[48 + f] == 0 && p.b[32 + f] == -Engine.P && p.b[40 + f] == 0) p.ep = 40 + f;
                                if (!white && prevB[8 + f] == Engine.P && p.b[8 + f] == 0 && p.b[24 + f] == Engine.P && p.b[16 + f] == 0) p.ep = 16 + f;
                            }
                            prevB = p.b.clone();
                            Engine.Result r = null;
                            String uci = sf != null ? sf.best(Stockfish.fen(p.b, white, p.castle, p.ep), 600) : null;
                            if (uci != null) {
                                int mv = (uci.charAt(0) - 'a') + 8 * (uci.charAt(1) - '1') | ((uci.charAt(2) - 'a') + 8 * (uci.charAt(3) - '1')) << 6;
                                if (uci.length() > 4) mv |= ("  nbrq".indexOf(uci.charAt(4)) ) << 12;
                                r = new Engine.Result(); r.move = mv;
                            } else r = new Engine().best(p, 1200, 9);
                            if (r.gameOver) msg = r.note;
                            else {
                                msg = (white ? "White" : "Black") + ": " + Engine.describe(p, r.move) + "\n[" + (uci != null ? "SF" : "fallback") + "] " + Stockfish.fen(p.b, white, p.castle, p.ep).split(" ")[0];
                                hlm = new int[]{r.move & 63, (r.move >> 6) & 63};
                            }
                        }
                    }
                } catch (Throwable e) { msg = "Error: " + e; }
                final String fm = msg; final int[] fh = hlm; final BoardReader.Scan fs = sc;
                ui.post(() -> {
                    result.setText(fm);
                    if (fh != null) hl.show(fs, fh, white);
                });
            }).start();
        });
    }

    void afterFreshFrame(Runnable r) {
        final int c0 = frames;
        final long t0 = System.currentTimeMillis();
        new Runnable() {
            @Override public void run() {
                long dt = System.currentTimeMillis() - t0;
                if ((frames > c0 && dt > 100) || dt > 700) r.run(); else ui.postDelayed(this, 25);
            }
        }.run();
    }

    @Override public void onDestroy() {
        try { if (panel != null) wm.removeView(panel); } catch (Exception e) {}
        try { if (hl != null) wm.removeView(hl); } catch (Exception e) {}
        if (sf != null) sf.stop();
        if (vd != null) vd.release();
        if (latest != null) latest.close();
        if (ir != null) ir.close();
        if (mp != null) mp.stop();
        super.onDestroy();
    }

    static class HighlightView extends View {
        Paint p = new Paint();
        float[] r = null;
        Runnable hide = this::clear;
        HighlightView(Context c) { super(c); p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(8); }
        void clear() { r = null; invalidate(); }
        void show(BoardReader.Scan s, int[] m, boolean white) {
            float q = s.size / 8f;
            r = new float[8];
            for (int i = 0; i < 2; i++) {
                int sq = m[i], file = sq & 7, rank = sq >> 3;
                int col = white ? file : 7 - file, row = white ? 7 - rank : rank;
                r[i * 4] = s.left + col * q; r[i * 4 + 1] = s.top + row * q;
                r[i * 4 + 2] = r[i * 4] + q; r[i * 4 + 3] = r[i * 4 + 1] + q;
            }
            invalidate();
            removeCallbacks(hide);
            postDelayed(hide, 10000);
        }
        @Override protected void onDraw(Canvas c) {
            if (r == null) return;
            p.setColor(0xFFFF9800); c.drawRect(r[0], r[1], r[2], r[3], p);
            p.setColor(0xFF2196F3); c.drawRect(r[4], r[5], r[6], r[7], p);
        }
    }
}
