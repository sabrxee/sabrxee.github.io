import com.sabrxee.chesshelper.*;
import java.awt.image.BufferedImage;
import java.io.*;
import javax.imageio.ImageIO;

/** Builds assets/templates.txt from a reference screenshot (white at the bottom) and checks the readback. */
public class TemplateTool {
    static final String[] ROWS = {"rnb1kbnr", "ppppqppp", "8", "4p3", "4P3", "5N2", "PPPP1PPP", "RNBQKB1R"};

    public static void main(String[] a) throws Exception {
        BufferedImage im = ImageIO.read(new File(a[0]));
        int w = im.getWidth(), h = im.getHeight();
        int[] px = im.getRGB(0, 0, w, h, null, 0, w);
        BoardReader.Scan s = BoardReader.scan(px, w, h);
        if (s.error != null) throw new RuntimeException(s.error);
        System.out.println("board " + s.left + "," + s.top + " size " + s.size);
        float[][][] sum = new float[2][7][BoardReader.G * BoardReader.G];
        int[][] n = new int[2][7];
        String all = "";
        for (String r : ROWS) { String x = ""; for (char c : r.toCharArray()) x += Character.isDigit(c) ? ".".repeat(c - '0') : c; all += x; }
        for (int i = 0; i < 64; i++) {
            char c = all.charAt(i);
            if (c == '.' || c == '1') { if (!s.sq[i].empty) System.out.println("expected empty at " + i); continue; }
            int col = Character.isUpperCase(c) ? 0 : 1;
            int ty = "pnbrqk".indexOf(Character.toLowerCase(c)) + 1;
            for (int k = 0; k < sum[col][ty].length; k++) sum[col][ty][k] += s.sq[i].f[k];
            n[col][ty]++;
        }
        try (PrintWriter pw = new PrintWriter(a[1])) {
            for (int col = 0; col < 2; col++)
                for (int ty = 1; ty <= 6; ty++) {
                    StringBuilder sb = new StringBuilder((col == 0 ? "w " : "b ") + ty);
                    for (float v : sum[col][ty]) sb.append(String.format(" %.2f", v / n[col][ty]));
                    pw.println(sb);
                }
        }
        BoardReader.Templates t = BoardReader.Templates.load(new FileInputStream(a[1]));
        int[] b = BoardReader.toBoard(s, t, true);
        StringBuilder out = new StringBuilder();
        for (int r = 7; r >= 0; r--) {
            for (int f = 0; f < 8; f++) {
                int v = b[r * 8 + f];
                out.append(v == 0 ? '.' : "PNBRQKpnbrqk".charAt(v > 0 ? v - 1 : 5 - v));
            }
            out.append('\n');
        }
        System.out.print(out);
    }
}
