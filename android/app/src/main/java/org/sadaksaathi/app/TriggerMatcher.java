package org.sadaksaathi.app;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Decides whether overheard speech names a civic problem. It is a line-for-line port of the
 * matching in shared/parser.js (strict mode), driven by listen-rules.tsv which is generated from
 * that same file, so the phone and the server agree. Pure Java on purpose: it is unit-tested on a
 * plain JVM against the JavaScript parser (see android/test).
 *
 * Nothing here stores or logs the text it is given.
 */
public final class TriggerMatcher {

    /** What was recognised: only interpreted facts, never the words. */
    public static final class Hit {
        public final String category;
        public final String severity;
        Hit(String category, String severity) { this.category = category; this.severity = severity; }
    }

    private static final Pattern NATIVE = Pattern.compile("[^\\u0000-\\u024f]");
    private static final Pattern COMBINING = Pattern.compile("[\\u0300-\\u036f]");
    private static final Pattern BOUNDARY_H = Pattern.compile("([bcdgjkpt])h+");
    private static final Pattern DOUBLED = Pattern.compile("(.)\\1+");
    private static final Pattern TRAILING_VOWELS = Pattern.compile("[aeiou]+$");
    private static final Pattern MATRAS_AT_END = Pattern.compile("[\\u093e-\\u094d\\u0900-\\u0903]+$");
    private static final Pattern CLAUSE_PUNCT = Pattern.compile("[,.;!?\\u0964]+");
    private static final Pattern NOT_WORD = Pattern.compile("[^\\p{L}\\p{N}\\p{M}']+");

    private static final class Keyword {
        final String[] parts;
        final boolean nativeScript;
        Keyword(String[] parts, boolean nativeScript) { this.parts = parts; this.nativeScript = nativeScript; }
    }

    private static final class SeverityRule {
        final String severity;
        final List<Keyword> keywords = new ArrayList<>();
        SeverityRule(String severity) { this.severity = severity; }
    }

    private final Map<String, List<Keyword>> categories = new LinkedHashMap<>();
    private final List<SeverityRule> severities = new ArrayList<>();
    private final Set<String> negateAfter = new HashSet<>();
    private final Set<String> negateBefore = new HashSet<>();
    private final Set<String> clauseBreak = new HashSet<>();

    public TriggerMatcher(InputStream rules) throws IOException {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(rules, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                String[] cells = line.split("\t", -1);
                if (cells.length != 3) continue;
                String kind = cells[0];
                String label = cells[1];
                String word = cells[2];
                switch (kind) {
                    case "C": categories.computeIfAbsent(label, key -> new ArrayList<>()).add(compile(word)); break;
                    case "S": severityRule(label).keywords.add(compile(word)); break;
                    case "A": negateAfter.add(normalizeToken(word)); break;
                    case "B": negateBefore.add(normalizeToken(word)); break;
                    case "K": clauseBreak.add(normalizeToken(word)); break;
                    default: break;
                }
            }
        }
    }

    private SeverityRule severityRule(String name) {
        for (SeverityRule rule : severities) if (rule.severity.equals(name)) return rule;
        SeverityRule rule = new SeverityRule(name);
        severities.add(rule);
        return rule;
    }

    // ---- text normalisation (mirrors shared/parser.js) ---------------------------------------

    static String skeleton(String word) {
        String w = Normalizer.normalize(word.toLowerCase(Locale.ROOT), Normalizer.Form.NFKD);
        w = COMBINING.matcher(w).replaceAll("");
        w = w.replace("aa", "a").replace("ee", "i").replace("oo", "u").replace("ii", "i").replace("uu", "u");
        w = w.replace("w", "v").replace("z", "j").replace("ph", "f");
        w = BOUNDARY_H.matcher(w).replaceAll("$1");
        w = DOUBLED.matcher(w).replaceAll("$1");
        if (w.length() > 4 && w.endsWith("s")) w = w.substring(0, w.length() - 1);
        if (w.length() > 3) w = TRAILING_VOWELS.matcher(w).replaceAll("");
        return w;
    }

    static String normalizeToken(String token) {
        return NATIVE.matcher(token).find() ? Normalizer.normalize(token, Normalizer.Form.NFC) : skeleton(token);
    }

    static List<String> tokenize(String text) {
        String prepared = Normalizer.normalize(text == null ? "" : text, Normalizer.Form.NFC).toLowerCase(Locale.ROOT);
        prepared = CLAUSE_PUNCT.matcher(prepared).replaceAll(" zzclausezz ");
        List<String> tokens = new ArrayList<>();
        for (String piece : NOT_WORD.split(prepared)) if (!piece.isEmpty()) tokens.add(piece);
        return tokens;
    }

    private static Keyword compile(String keyword) {
        List<String> raw = tokenize(keyword);
        String[] parts = new String[raw.size()];
        for (int i = 0; i < parts.length; i++) parts[i] = normalizeToken(raw.get(i));
        return new Keyword(parts, NATIVE.matcher(keyword).find());
    }

    // ---- matching ----------------------------------------------------------------------------

    private static boolean tokenMatches(String textToken, String keywordToken, boolean nativeScript) {
        if (textToken.equals(keywordToken)) return true;
        if (!nativeScript) return false;
        String stem = MATRAS_AT_END.matcher(keywordToken).replaceAll("");
        return textToken.startsWith(stem.isEmpty() ? keywordToken : stem);
    }

    private int find(List<String> tokens, Keyword keyword, boolean checkNegation) {
        int length = keyword.parts.length;
        if (length == 0) return -1;
        for (int start = 0; start + length <= tokens.size(); start++) {
            boolean ok = true;
            for (int offset = 0; offset < length; offset++) {
                if (!tokenMatches(tokens.get(start + offset), keyword.parts[offset], keyword.nativeScript)) { ok = false; break; }
            }
            if (!ok) continue;
            if (checkNegation && isNegated(tokens, start, start + length - 1)) continue;
            return start;
        }
        return -1;
    }

    private boolean isNegated(List<String> tokens, int first, int last) {
        for (int i = last + 1; i <= Math.min(tokens.size() - 1, last + 3); i++) {
            if (negateAfter.contains(tokens.get(i))) return true;
            if (clauseBreak.contains(tokens.get(i))) break;
        }
        for (int i = first - 1; i >= Math.max(0, first - 2); i--) {
            if (clauseBreak.contains(tokens.get(i))) break;
            if (negateBefore.contains(tokens.get(i))) return true;
        }
        return false;
    }

    /**
     * @return the problem heard, or null when the words do not clearly name one. Like the app's
     *     "strict" mode it needs a strong keyword and at least two words, so chatter is ignored.
     */
    public Hit match(String text) {
        if (text == null) return null;
        String trimmed = text.trim();
        if (trimmed.isEmpty() || trimmed.split("\\s+").length < 2) return null;

        List<String> raw = tokenize(trimmed);
        List<String> tokens = new ArrayList<>(raw.size());
        for (String token : raw) tokens.add(normalizeToken(token));

        String best = null;
        int bestScore = 0;
        for (Map.Entry<String, List<Keyword>> rule : categories.entrySet()) {
            int score = 0;
            for (Keyword keyword : rule.getValue()) if (find(tokens, keyword, false) != -1) score += keyword.parts.length;
            if (score > bestScore) { best = rule.getKey(); bestScore = score; }
        }
        if (best == null) return null;

        String severity = null;
        outer:
        for (SeverityRule rule : severities) {
            for (Keyword keyword : rule.keywords) {
                if (find(tokens, keyword, true) != -1) { severity = rule.severity; break outer; }
            }
        }
        // Live wires and open manholes hurt people: never below High.
        if (best.equals("Electrical hazard") && (severity == null || severity.equals("Low") || severity.equals("Normal"))) severity = "High";
        return new Hit(best, severity == null ? "Normal" : severity);
    }
}
