import java.io.FileInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.List;
import org.sadaksaathi.app.TriggerMatcher;

/** Checks the Java matcher against what shared/parser.js says. Run: scripts/test-android-matcher.sh */
public class GoldenTest {
    public static void main(String[] args) throws IOException {
        TriggerMatcher matcher = new TriggerMatcher(new FileInputStream(args[0]));
        List<String> lines = Files.readAllLines(Paths.get(args[1]), StandardCharsets.UTF_8);
        int failures = 0;
        for (String line : lines) {
            if (line.isEmpty()) continue;
            String[] cells = line.split("\t", -1);
            TriggerMatcher.Hit hit = matcher.match(cells[0]);
            String category = hit == null ? "-" : hit.category;
            String severity = hit == null ? "-" : hit.severity;
            if (!category.equals(cells[1]) || !severity.equals(cells[2])) {
                failures++;
                System.out.println("MISMATCH \"" + cells[0] + "\": java=" + category + "/" + severity + " js=" + cells[1] + "/" + cells[2]);
            }
        }
        System.out.println((lines.size() - failures) + "/" + lines.size() + " golden cases agree with the JavaScript parser");
        if (failures > 0) System.exit(1);
    }
}
