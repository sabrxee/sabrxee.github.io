package com.sabrxee.chesshelper;

import java.util.Arrays;

/** Small self-contained chess engine: legal move generation + alpha-beta search. */
public class Engine {
    public static final int P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
    static final int[] VAL = {0, 100, 320, 330, 500, 900, 0};
    static final int[] NDF = {1, 2, 2, 1, -1, -2, -2, -1}, NDR = {2, 1, -1, -2, -2, -1, 1, 2};
    static final int[] KDF = {1, 1, 1, 0, -1, -1, -1, 0}, KDR = {1, 0, -1, -1, -1, 0, 1, 1};
    static final int[] BDF = {1, 1, -1, -1}, BDR = {1, -1, 1, -1};
    static final int[] RDF = {1, -1, 0, 0}, RDR = {0, 0, 1, -1};
    static final int MATE = 30000;

    public static class Pos {
        public int[] b = new int[64]; // index = rank*8+file, rank 0 = rank 1; + white, - black
        public boolean wtm = true;
        public int castle; // 1 WK, 2 WQ, 4 BK, 8 BQ
        public int ep = -1;

        Pos copy() {
            Pos p = new Pos();
            System.arraycopy(b, 0, p.b, 0, 64);
            p.wtm = wtm; p.castle = castle; p.ep = ep;
            return p;
        }
    }

    static boolean attacked(int[] b, int sq, boolean byWhite) {
        int f = sq & 7, r = sq >> 3, s = byWhite ? 1 : -1;
        int pr = byWhite ? r - 1 : r + 1;
        if (pr >= 0 && pr < 8) {
            for (int df = -1; df <= 1; df += 2) {
                int pf = f + df;
                if (pf >= 0 && pf < 8 && b[pr * 8 + pf] == s * P) return true;
            }
        }
        for (int i = 0; i < 8; i++) {
            int nf = f + NDF[i], nr = r + NDR[i];
            if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8 && b[nr * 8 + nf] == s * N) return true;
            nf = f + KDF[i]; nr = r + KDR[i];
            if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8 && b[nr * 8 + nf] == s * K) return true;
        }
        for (int d = 0; d < 4; d++) {
            int nf = f + BDF[d], nr = r + BDR[d];
            while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
                int v = b[nr * 8 + nf];
                if (v != 0) { if (v == s * B || v == s * Q) return true; break; }
                nf += BDF[d]; nr += BDR[d];
            }
            nf = f + RDF[d]; nr = r + RDR[d];
            while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
                int v = b[nr * 8 + nf];
                if (v != 0) { if (v == s * R || v == s * Q) return true; break; }
                nf += RDF[d]; nr += RDR[d];
            }
        }
        return false;
    }

    static int kingSq(int[] b, boolean white) {
        int k = white ? K : -K;
        for (int i = 0; i < 64; i++) if (b[i] == k) return i;
        return -1;
    }

    static boolean inCheck(Pos p, boolean white) {
        int k = kingSq(p.b, white);
        return k >= 0 && attacked(p.b, k, !white);
    }

    static int mv(int from, int to, int promo) { return from | (to << 6) | (promo << 12); }

    /** Pseudo-legal moves. Returns count. */
    static int gen(Pos p, int[] out, boolean capsOnly) {
        int n = 0, side = p.wtm ? 1 : -1;
        int[] b = p.b;
        for (int sq = 0; sq < 64; sq++) {
            int v = b[sq];
            if (v * side <= 0) continue;
            int t = Math.abs(v), f = sq & 7, r = sq >> 3;
            if (t == P) {
                int dir = side, start = p.wtm ? 1 : 6, promoR = p.wtm ? 7 : 0, nr = r + dir;
                if (nr < 0 || nr > 7) continue;
                if (b[nr * 8 + f] == 0 && (!capsOnly || nr == promoR)) {
                    out[n++] = mv(sq, nr * 8 + f, nr == promoR ? Q : 0);
                    if (r == start && !capsOnly && b[(nr + dir) * 8 + f] == 0) out[n++] = mv(sq, (nr + dir) * 8 + f, 0);
                }
                for (int df = -1; df <= 1; df += 2) {
                    int nf = f + df;
                    if (nf < 0 || nf > 7) continue;
                    int to = nr * 8 + nf;
                    if (b[to] * side < 0 || to == p.ep) out[n++] = mv(sq, to, nr == promoR ? Q : 0);
                }
            } else if (t == N || t == K) {
                int[] df = t == N ? NDF : KDF, dr = t == N ? NDR : KDR;
                for (int i = 0; i < 8; i++) {
                    int nf = f + df[i], nr = r + dr[i];
                    if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
                    int to = nr * 8 + nf, tv = b[to];
                    if (tv * side > 0) continue;
                    if (capsOnly && tv == 0) continue;
                    out[n++] = mv(sq, to, 0);
                }
                if (t == K && !capsOnly) {
                    if (p.wtm && sq == 4) {
                        if ((p.castle & 1) != 0 && b[5] == 0 && b[6] == 0 && b[7] == R
                                && !attacked(b, 4, false) && !attacked(b, 5, false) && !attacked(b, 6, false)) out[n++] = mv(4, 6, 0);
                        if ((p.castle & 2) != 0 && b[1] == 0 && b[2] == 0 && b[3] == 0 && b[0] == R
                                && !attacked(b, 4, false) && !attacked(b, 3, false) && !attacked(b, 2, false)) out[n++] = mv(4, 2, 0);
                    } else if (!p.wtm && sq == 60) {
                        if ((p.castle & 4) != 0 && b[61] == 0 && b[62] == 0 && b[63] == -R
                                && !attacked(b, 60, true) && !attacked(b, 61, true) && !attacked(b, 62, true)) out[n++] = mv(60, 62, 0);
                        if ((p.castle & 8) != 0 && b[57] == 0 && b[58] == 0 && b[59] == 0 && b[56] == -R
                                && !attacked(b, 60, true) && !attacked(b, 59, true) && !attacked(b, 58, true)) out[n++] = mv(60, 58, 0);
                    }
                }
            } else {
                for (int d = 0; d < 4; d++) {
                    for (int pass = 0; pass < 2; pass++) {
                        if (pass == 0 && t == R) continue;
                        if (pass == 1 && t == B) continue;
                        int ddf = pass == 0 ? BDF[d] : RDF[d], ddr = pass == 0 ? BDR[d] : RDR[d];
                        int nf = f + ddf, nr = r + ddr;
                        while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
                            int to = nr * 8 + nf, tv = b[to];
                            if (tv * side > 0) break;
                            if (!capsOnly || tv != 0) out[n++] = mv(sq, to, 0);
                            if (tv != 0) break;
                            nf += ddf; nr += ddr;
                        }
                    }
                }
            }
        }
        return n;
    }

    static Pos apply(Pos p, int m) {
        int from = m & 63, to = (m >> 6) & 63, promo = (m >> 12) & 7;
        Pos q = p.copy();
        int v = q.b[from], t = Math.abs(v), side = v > 0 ? 1 : -1, cap = q.b[to];
        q.b[to] = v; q.b[from] = 0;
        if (t == P && to == p.ep && cap == 0 && (from & 7) != (to & 7)) q.b[side > 0 ? to - 8 : to + 8] = 0;
        if (promo != 0) q.b[to] = side * promo;
        q.ep = -1;
        if (t == P && Math.abs(to - from) == 16) q.ep = (from + to) / 2;
        if (t == K) {
            if (Math.abs(to - from) == 2) {
                if (to > from) { q.b[to - 1] = q.b[to + 1]; q.b[to + 1] = 0; }
                else { q.b[to + 1] = q.b[to - 2]; q.b[to - 2] = 0; }
            }
            q.castle &= side > 0 ? ~3 : ~12;
        }
        if (from == 0 || to == 0) q.castle &= ~2;
        if (from == 7 || to == 7) q.castle &= ~1;
        if (from == 56 || to == 56) q.castle &= ~8;
        if (from == 63 || to == 63) q.castle &= ~4;
        q.wtm = !p.wtm;
        return q;
    }

    static int legal(Pos p, int[] out, boolean capsOnly) {
        int[] tmp = new int[256];
        int n = gen(p, tmp, capsOnly), c = 0;
        for (int i = 0; i < n; i++) {
            Pos q = apply(p, tmp[i]);
            if (!inCheck(q, p.wtm)) out[c++] = tmp[i];
        }
        return c;
    }

    static int eval(Pos p) { // from side-to-move perspective
        int score = 0, nonPawn = 0, wb = 0, bb = 0;
        for (int i = 0; i < 64; i++) if (p.b[i] != 0 && Math.abs(p.b[i]) != P && Math.abs(p.b[i]) != K) nonPawn += VAL[Math.abs(p.b[i])];
        boolean endgame = nonPawn < 2400;
        for (int sq = 0; sq < 64; sq++) {
            int v = p.b[sq];
            if (v == 0) continue;
            int t = Math.abs(v), s = v > 0 ? 1 : -1, f = sq & 7, r = sq >> 3;
            int rr = s > 0 ? r : 7 - r;
            int cd = Math.max(Math.abs(2 * f - 7), Math.abs(2 * r - 7)); // 1..7
            int x = VAL[t];
            switch (t) {
                case P: x += rr * 8 + ((f == 3 || f == 4) ? rr * 3 : 0); if (rr >= 5) x += 15 * (rr - 4); break;
                case N: x += (7 - cd) * 4; break;
                case B: x += (7 - cd) * 3; if (s > 0) wb++; else bb++; break;
                case R: if (rr == 6) x += 20; break;
                case Q: x += (7 - cd); break;
                case K:
                    if (endgame) x += (7 - cd) * 5;
                    else { x -= rr * 10; if (rr == 0 && (f <= 2 || f >= 6)) x += 30; }
                    break;
            }
            score += s * x;
        }
        if (wb >= 2) score += 30;
        if (bb >= 2) score -= 30;
        return p.wtm ? score : -score;
    }

    // ---- search ----
    long deadline; boolean stop; long nodes;

    int order(Pos p, int[] mvs, int n, long[] keys, int first) {
        for (int i = 0; i < n; i++) {
            int m = mvs[i], from = m & 63, to = (m >> 6) & 63, promo = (m >> 12) & 7;
            int victim = Math.abs(p.b[to]), att = Math.abs(p.b[from]);
            int s = 0;
            if (m == first) s = 100000;
            else {
                if (victim != 0) s = 10000 + 10 * VAL[victim] - VAL[att] / 10;
                else if (att == P && to == p.ep) s = 10000 + 900;
                if (promo != 0) s += 9000;
            }
            keys[i] = ((long) s << 20) | m;
        }
        Arrays.sort(keys, 0, n);
        return n;
    }

    int quiesce(Pos p, int alpha, int beta) {
        if ((++nodes & 2047) == 0 && System.currentTimeMillis() > deadline) stop = true;
        if (stop) return 0;
        int stand = eval(p);
        if (stand >= beta) return beta;
        if (stand > alpha) alpha = stand;
        int[] mvs = new int[256]; long[] keys = new long[256];
        int n = legal(p, mvs, true);
        order(p, mvs, n, keys, -1);
        for (int i = n - 1; i >= 0; i--) {
            int m = (int) (keys[i] & 0xFFFFF);
            int sc = -quiesce(apply(p, m), -beta, -alpha);
            if (stop) return 0;
            if (sc >= beta) return beta;
            if (sc > alpha) alpha = sc;
        }
        return alpha;
    }

    int search(Pos p, int depth, int alpha, int beta, int ply) {
        if ((++nodes & 2047) == 0 && System.currentTimeMillis() > deadline) stop = true;
        if (stop) return 0;
        boolean chk = inCheck(p, p.wtm);
        if (chk) depth++;
        if (depth <= 0) return quiesce(p, alpha, beta);
        int[] mvs = new int[256]; long[] keys = new long[256];
        int n = legal(p, mvs, false);
        if (n == 0) return chk ? -MATE + ply : 0;
        order(p, mvs, n, keys, -1);
        for (int i = n - 1; i >= 0; i--) {
            int m = (int) (keys[i] & 0xFFFFF);
            int sc = -search(apply(p, m), depth - 1, -beta, -alpha, ply + 1);
            if (stop) return 0;
            if (sc >= beta) return beta;
            if (sc > alpha) alpha = sc;
        }
        return alpha;
    }

    public static class Result { public int move = -1; public int score; public int depth; public boolean gameOver; public String note; }

    public Result best(Pos p, long millis, int maxDepth) {
        Result res = new Result();
        deadline = System.currentTimeMillis() + millis; stop = false; nodes = 0;
        int[] mvs = new int[256]; long[] keys = new long[256];
        int n = legal(p, mvs, false);
        if (n == 0) { res.gameOver = true; res.note = inCheck(p, p.wtm) ? "Checkmate - no moves." : "Stalemate - no moves."; return res; }
        res.move = mvs[0];
        int first = -1;
        for (int d = 1; d <= maxDepth; d++) {
            order(p, mvs, n, keys, first);
            int alpha = -MATE - 1, bestM = -1, bestS = -MATE - 1;
            for (int i = n - 1; i >= 0; i--) {
                int m = (int) (keys[i] & 0xFFFFF);
                int sc = -search(apply(p, m), d - 1, -MATE - 1, -alpha, 1);
                if (stop) break;
                if (sc > bestS) { bestS = sc; bestM = m; }
                if (sc > alpha) alpha = sc;
            }
            if (stop) break;
            res.move = bestM; res.score = bestS; res.depth = d; first = bestM;
            if (Math.abs(bestS) > MATE - 100) break;
        }
        return res;
    }

    // ---- text ----
    static final String[] NAMES = {"", "Pawn", "Knight", "Bishop", "Rook", "Queen", "King"};

    public static String sq(int s) { return "" + (char) ('a' + (s & 7)) + (char) ('1' + (s >> 3)); }

    public static String describe(Pos p, int m) {
        int from = m & 63, to = (m >> 6) & 63, promo = (m >> 12) & 7;
        int t = Math.abs(p.b[from]);
        String s;
        if (t == K && Math.abs(to - from) == 2) s = to > from ? "Castle kingside (O-O)" : "Castle queenside (O-O-O)";
        else {
            boolean cap = p.b[to] != 0 || (t == P && to == p.ep && (from & 7) != (to & 7));
            s = NAMES[t] + " " + sq(from) + (cap ? " takes " : " to ") + sq(to);
            if (promo != 0) s += " = " + NAMES[promo];
        }
        Pos q = apply(p, m);
        int[] tmp = new int[256];
        if (inCheck(q, q.wtm)) s += legal(q, tmp, false) == 0 ? " - CHECKMATE" : " - check";
        return s;
    }
}
