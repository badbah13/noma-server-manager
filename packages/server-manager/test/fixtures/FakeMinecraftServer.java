import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

/**
 * Test fixture that behaves like a small Minecraft server console.
 * It is started by the real Java runtime via "java -jar server.jar nogui".
 */
public class FakeMinecraftServer {
    public static void main(String[] args) throws Exception {
        boolean hang = false;
        boolean crashOnStart = false;
        for (String a : args) {
            if (a.equals("--hang")) hang = true;
            if (a.equals("--crash-on-start")) crashOnStart = true;
        }
        System.out.println("[12:00:00] [Server thread/INFO]: Starting minecraft server version 26.4.1");
        Thread.sleep(250);
        if (crashOnStart) {
            System.out.println("[12:00:00] [Server thread/ERROR]: Encountered an unexpected exception");
            System.out.println("java.lang.OutOfMemoryError: Java heap space");
            System.exit(1);
        }
        System.out.println("[12:00:01] [Server thread/INFO]: Done (0.412s)! For help, type \"help\"");
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
        List<String> players = new ArrayList<>();
        String line;
        while ((line = br.readLine()) != null) {
            line = line.trim();
            String lower = line.toLowerCase();
            if (lower.equals("stop")) {
                if (hang) continue;
                System.out.println("[12:00:02] [Server thread/INFO]: Stopping the server");
                System.out.println("[12:00:02] [Server thread/INFO]: Saving worlds");
                System.out.println("[12:00:02] [Server thread/INFO]: All dimensions are saved");
                Thread.sleep(120);
                System.exit(0);
            } else if (lower.equals("list")) {
                System.out.println("[12:00:03] [Server thread/INFO]: There are " + players.size() + " of a max of 20 players online: " + String.join(", ", players));
            } else if (lower.equals("tps")) {
                System.out.println("[12:00:03] [Server thread/INFO]: TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0");
            } else if (lower.startsWith("say ")) {
                System.out.println("[12:00:03] [Server thread/INFO]: [Server] " + line.substring(4));
            } else if (lower.startsWith("simjoin ")) {
                String n = line.substring(8).trim();
                players.add(n);
                System.out.println("[12:00:04] [Server thread/INFO]: " + n + " joined the game");
            } else if (lower.startsWith("simleave ")) {
                String n = line.substring(9).trim();
                players.remove(n);
                System.out.println("[12:00:04] [Server thread/INFO]: " + n + " left the game");
            } else if (lower.equals("simcrash")) {
                System.out.println("[12:00:05] [Server thread/ERROR]: Encountered an unexpected exception");
                System.out.println("java.lang.OutOfMemoryError: Java heap space");
                System.err.println("Exception in server tick loop");
                System.exit(1);
            } else if (lower.equals("simhang")) {
                hang = true;
                System.out.println("[12:00:06] [Server thread/INFO]: Hanging now");
            } else if (lower.startsWith("save-all")) {
                System.out.println("[12:00:03] [Server thread/INFO]: Saved the game");
            } else if (lower.equals("save-off") || lower.equals("save-on")) {
                // no output needed
            } else if (lower.startsWith("whitelist add ")) {
                String n = line.substring(14).trim();
                System.out.println("[12:00:03] [Server thread/INFO]: Added " + n + " to the whitelist");
                try {
                    Files.writeString(Paths.get("whitelist.json"),
                        "[{\"uuid\":\"00000000-0000-0000-0000-000000000000\",\"name\":\"" + n + "\"}]");
                } catch (Exception e) {
                    // ignore
                }
            } else if (lower.startsWith("simwhisper")) {
                System.out.println("[12:00:03] [Server thread/INFO]: <Notch> hello there");
            }
        }
    }
}
