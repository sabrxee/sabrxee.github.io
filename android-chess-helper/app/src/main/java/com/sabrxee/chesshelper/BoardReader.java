package com.sabrxee.chesshelper;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;

/** Finds a Chess.com-style green board in a screenshot and reads the pieces on it. */
public class BoardReader {
    public static final int G = 24;            // feature grid
    static final double A = 0.08, E = 0.92;

    public static class Feature {
        public boolean empty, white;
        public float[] f = new float[G * G];
        public boolean[] unk = new boolean[G * G];
    }

    public static class Scan {
        public int left, top, size;
        public Feature[] sq = new Feature[64]; // image order: row*8+col, row 0 = top
        public String error;
    }

    public static class Templates {
        public float[][][] t = new float[2][7][]; // [0 white,1 black][type]

        public static Templates load(InputStream in) throws Exception {
            Templates T = new Templates();
            BufferedReader br = new BufferedReader(new InputStreamReader(in));
            String line;
            while ((line = br.readLine()) != null) {
                String[] p = line.trim().split(" ");
                if (p.length < G * G + 2) continue;
                float[] v = new float[G * G];
                for (int i = 0; i < G * G; i++) v[i] = Float.parseFloat(p[i + 2]);
                T.t[p[0].equals("w") ? 0 : 1][Integer.parseInt(p[1])] = v;
            }
            return T;
        }

        public int classify(Feature ft) {
            int c = ft.white ? 0 : 1, best = Engine.P;
            double bd = 1e18;
            for (int ty = 1; ty <= 6; ty++) {
                float[] tp = t[c][ty];
                if (tp == null) continue;
                double d = 0; int k = 0;
                for (int i = 0; i < G * G; i++) { if (ft.unk[i]) continue; double x = ft.f[i] - tp[i]; d += x * x; k++; }
                d = d * (G * G) / Math.max(k, 1);
                if (d < bd) { bd = d; best = ty; }
            }
            return best;
        }
    }

    static boolean near(int px, int r, int g, int b, int tol) {
        return Math.abs(((px >> 16) & 255) - r) <= tol && Math.abs(((px >> 8) & 255) - g) <= tol && Math.abs((px & 255) - b) <= tol;
    }

    public static Scan scan(int[] px, int w, int h) {
        Scan s = new Scan();
        int[] rows = new int[h], cols = new int[w];
        for (int y = 0; y < h; y++) {
            int o = y * w;
            for (int x = 0; x < w; x++) {
                int p = px[o + x];
                if (near(p, 238, 238, 210, 14) || near(p, 118, 150, 86, 14)) { rows[y]++; cols[x]++; }
            }
        }
        int mr = 0;
        for (int v : rows) mr = Math.max(mr, v);
        if (mr < w / 4) { s.error = "No green Chess.com board found on screen."; return s; }
        int y0 = -1, y1 = -1;
        for (int y = 0; y < h; y++) if (rows[y] >= 0.15 * mr) { if (y0 < 0) y0 = y; y1 = y; }
        java.util.Arrays.fill(cols, 0);
        for (int y = y0; y <= y1; y++) {
            int o = y * w;
            for (int x = 0; x < w; x++) {
                int p = px[o + x];
                if (near(p, 238, 238, 210, 14) || near(p, 118, 150, 86, 14)) cols[x]++;
            }
        }
        int mc = 0;
        for (int v : cols) mc = Math.max(mc, v);
        int x0 = -1, x1 = -1;
        for (int x = 0; x < w; x++) if (cols[x] >= 0.15 * mc) { if (x0 < 0) x0 = x; x1 = x; }
        int bw = x1 - x0 + 1, bh = y1 - y0 + 1;
        if (Math.abs(bw - bh) > 0.06 * Math.max(bw, bh) || bw < 200) { s.error = "Board not square (found " + bw + "x" + bh + ")."; return s; }
        s.left = x0; s.top = y0; s.size = (bw + bh) / 2;
        double q = s.size / 8.0;
        for (int ri = 0; ri < 8; ri++)
            for (int ci = 0; ci < 8; ci++) s.sq[ri * 8 + ci] = feature(px, w, (int) Math.round(s.left + ci * q), (int) Math.round(s.top + ri * q), q);
        return s;
    }

    static Feature feature(int[] px, int w, int sx, int sy, double q) {
        Feature ft = new Feature();
        // background colour from a strip at the left edge of the square (pieces never reach it)
        long br = 0, bg = 0, bb = 0, bn = 0;
        for (int y = (int) (sy + 0.35 * q); y <= (int) (sy + 0.65 * q); y++)
            for (int x = (int) (sx + 0.03 * q); x <= (int) (sx + 0.09 * q); x++) {
                int p = px[y * w + x];
                br += (p >> 16) & 255; bg += (p >> 8) & 255; bb += p & 255; bn++;
            }
        int Rr = (int) (br / bn), Gg = (int) (bg / bn), Bb = (int) (bb / bn);
        int xa = (int) (sx + A * q), xb = (int) (sx + E * q), ya = (int) (sy + A * q), yb = (int) (sy + E * q);
        int[] cnt = new int[G * G], tot = new int[G * G], amb = new int[G * G];
        int fg = 0, all = 0, wc = 0, dc = 0;
        for (int y = ya; y < yb; y++)
            for (int x = xa; x < xb; x++) {
                int p = px[y * w + x];
                int r = (p >> 16) & 255, g = (p >> 8) & 255, b = p & 255;
                int gi = Math.min(G - 1, (y - ya) * G / (yb - ya)) * G + Math.min(G - 1, (x - xa) * G / (xb - xa));
                tot[gi]++; all++;
                if (Math.abs(r - Rr) + Math.abs(g - Gg) + Math.abs(b - Bb) > 40 && (Math.max(r, Math.max(g, b)) <= 110 || Math.min(r, Math.min(g, b)) >= 238)) {
                    cnt[gi]++; fg++;
                    if (Math.min(r, Math.min(g, b)) >= 240) wc++;
                    else if (Math.max(r, Math.max(g, b)) <= 120) dc++;
                } else if (Math.abs(r - Rr) + Math.abs(g - Gg) + Math.abs(b - Bb) > 40) amb[gi]++;
            }
        ft.empty = fg < 0.06 * all && fg < 0.5 * (all - 0);
        ft.white = wc > dc;
        for (int i = 0; i < G * G; i++) ft.unk[i] = tot[i] > 0 && amb[i] > 0.5 * tot[i];
        for (int i = 0; i < G * G; i++) ft.f[i] = tot[i] == 0 ? 0 : (float) cnt[i] / tot[i];
        return ft;
    }

    /** Builds a position (board array index rank*8+file) from a scan. userWhite = board shown from white's side. */
    public static int[] toBoard(Scan s, Templates t, boolean userWhite) {
        int[] b = new int[64];
        for (int ri = 0; ri < 8; ri++)
            for (int ci = 0; ci < 8; ci++) {
                Feature ft = s.sq[ri * 8 + ci];
                if (ft.empty) continue;
                int ty = t.classify(ft);
                int rank = userWhite ? 7 - ri : ri, file = userWhite ? ci : 7 - ci;
                b[rank * 8 + file] = ft.white ? ty : -ty;
            }
        return b;
    }
}
