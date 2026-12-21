package com.sabrxee.chesshelper;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;

public class MainActivity extends Activity {
    RadioButton white, black;

    @Override protected void onCreate(Bundle s) {
        super.onCreate(s);
        SharedPreferences sp = getSharedPreferences("p", 0);
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setPadding(40, 60, 40, 40);
        TextView t = new TextView(this);
        t.setText("Chess Helper\n\nFor training against the computer in offline / bot games only. Do not use it in games against real people.\n\n1. Pick your colour.\n2. Tap Start. Allow \"display over other apps\" if asked, then in the screen-capture dialog choose \"Entire screen\" (if offered) and Start now.\n3. Open your chess app (Chess.com green board, your side at the bottom). Tap the floating \"Best move\" button.\n\nYou can also switch White/Black on the floating panel.");
        t.setTextSize(16);
        l.addView(t);
        RadioGroup g = new RadioGroup(this);
        g.setOrientation(RadioGroup.HORIZONTAL);
        white = new RadioButton(this); white.setText("I'm White  ");
        black = new RadioButton(this); black.setText("I'm Black");
        g.addView(white); g.addView(black);
        (sp.getBoolean("white", true) ? white : black).setChecked(true);
        l.addView(g);
        Button b = new Button(this);
        b.setText("Start");
        b.setOnClickListener(v -> {
            sp.edit().putBoolean("white", white.isChecked()).apply();
            start();
        });
        l.addView(b);
        ScrollView sv = new ScrollView(this);
        sv.addView(l);
        setContentView(sv);
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
    }

    void start() {
        if (!Settings.canDrawOverlays(this)) {
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
            return;
        }
        MediaProjectionManager m = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
        startActivityForResult(m.createScreenCaptureIntent(), 42);
    }

    @Override protected void onActivityResult(int rq, int rc, Intent d) {
        if (rq == 42 && rc == RESULT_OK) {
            Intent i = new Intent(this, OverlayService.class);
            i.putExtra("rc", rc);
            i.putExtra("data", d);
            startForegroundService(i);
            moveTaskToBack(true);
        }
    }
}
