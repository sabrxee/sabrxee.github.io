package com.sabrxee.chesshelper;

import java.io.*;

/** Runs the bundled Stockfish binary over UCI. */
public class Stockfish {
    Process pr; BufferedReader in; OutputStream out;

    public static Stockfish start(String path) {
        try {
            Stockfish s = new Stockfish();
            s.pr = new ProcessBuilder(path).redirectErrorStream(true).start();
            s.in = new BufferedReader(new InputStreamReader(s.pr.getInputStream()));
            s.out = s.pr.getOutputStream();
            s.send("uci");
            s.waitFor("uciok");
            s.send("setoption name Hash value 64");
            s.send("setoption name Threads value 2");
            s.send("isready");
            s.waitFor("readyok");
            return s;
        } catch (Throwable e) { return null; }
    }

    void send(String c) throws IOException { out.write((c + "\n").getBytes()); out.flush(); }

    String waitFor(String prefix) throws IOException {
        String l;
        while ((l = in.readLine()) != null) if (l.startsWith(prefix)) return l;
        throw new IOException("engine closed");
    }

    /** Returns UCI move like "e2e4", or null. */
    public synchronized String best(String fen, int ms) {
        try {
            send("position fen " + fen);
            send("go movetime " + ms);
            String l = waitFor("bestmove");
            String[] t = l.split(" ");
            return t.length > 1 && !t[1].equals("(none)") ? t[1] : null;
        } catch (Throwable e) { return null; }
    }

    public void stop() { try { send("quit"); } catch (Throwable e) {} if (pr != null) pr.destroy(); }

    public static String fen(int[] b, boolean wtm, int castle, int ep) {
        StringBuilder sb = new StringBuilder();
        for (int r = 7; r >= 0; r--) {
            int e = 0;
            for (int f = 0; f < 8; f++) {
                int v = b[r * 8 + f];
                if (v == 0) { e++; continue; }
                if (e > 0) { sb.append(e); e = 0; }
                char c = "pnbrqk".charAt(Math.abs(v) - 1);
                sb.append(v > 0 ? Character.toUpperCase(c) : c);
            }
            if (e > 0) sb.append(e);
            if (r > 0) sb.append('/');
        }
        sb.append(wtm ? " w " : " b ");
        String c = (castle & 1) != 0 ? "K" : ""; if ((castle & 2) != 0) c += "Q";
        if ((castle & 4) != 0) c += "k"; if ((castle & 8) != 0) c += "q";
        sb.append(c.isEmpty() ? "-" : c).append(' ');
        sb.append(ep >= 0 ? Engine.sq(ep) : "-").append(" 0 1");
        return sb.toString();
    }
}
