package org.sadaksaathi.app;

import java.util.HashMap;
import java.util.Map;

/** Notification wording in Hindi and English (the app's own screens are translated in public/js/i18n.js). */
final class Labels {
    private static final Map<String, String> HINDI = new HashMap<>();

    static {
        HINDI.put("Pothole", "गड्ढे");
        HINDI.put("Road damage", "सड़क की खराबी");
        HINDI.put("Streetlight", "स्ट्रीट लाइट");
        HINDI.put("Water leakage", "पानी के रिसाव");
        HINDI.put("Garbage", "कचरे");
        HINDI.put("Drain / manhole", "नाली / मैनहोल");
        HINDI.put("Footpath / encroachment", "फुटपाथ / अतिक्रमण");
        HINDI.put("Traffic signal / signage", "ट्रैफ़िक सिग्नल / साइनबोर्ड");
        HINDI.put("Electrical hazard", "बिजली के खतरे");
        HINDI.put("Water supply", "पानी की सप्लाई");
        HINDI.put("Public toilet", "सार्वजनिक शौचालय");
        HINDI.put("Stray animals", "आवारा जानवरों");
        HINDI.put("Tree / park", "पेड़ / पार्क");
        HINDI.put("Pollution / noise", "प्रदूषण / शोर");
    }

    private Labels() {}

    static boolean isHindi(String language) {
        return language != null && language.toLowerCase().startsWith("hi");
    }

    static String reminderTitle(String language) {
        return isHindi(language) ? "सड़क साथी" : "Sadak Saathi";
    }

    static String reminderText(String language, String category) {
        if (isHindi(language)) {
            String name = HINDI.containsKey(category) ? HINDI.get(category) : "एक समस्या";
            return "हमने " + name + " की समस्या के बारे में सुना। दर्ज करने के लिए छुएँ।";
        }
        return "We heard about a " + category.toLowerCase() + " problem. Tap to report it.";
    }

    static String listeningTitle(String language) {
        return isHindi(language) ? "सड़क साथी सुन रहा है" : "Sadak Saathi is listening";
    }

    static String listeningText(String language) {
        return isHindi(language)
                ? "समस्या के शब्द सुनता है, कुछ सेव नहीं करता। रोकने के लिए बटन दबाएँ।"
                : "Listening for problem words. Nothing you say is saved. Tap Stop to turn off.";
    }

    static String stopLabel(String language) {
        return isHindi(language) ? "रोकें" : "Stop";
    }

    // ---- ride mode -----------------------------------------------------------------------------

    private static final Map<String, String> HAZARD_HI = new HashMap<>();
    private static final Map<String, String> HAZARD_EN = new HashMap<>();

    static {
        HAZARD_HI.put("Pothole", "गड्ढा");
        HAZARD_HI.put("Road damage", "टूटी सड़क");
        HAZARD_HI.put("Drain / manhole", "खुली नाली या मैनहोल");
        HAZARD_HI.put("Electrical hazard", "बिजली का खतरा");
        HAZARD_HI.put("Tree / park", "पेड़ की रुकावट");
        HAZARD_HI.put("Road roughness", "ऊबड़-खाबड़ सड़क");
        HAZARD_EN.put("Pothole", "a pothole");
        HAZARD_EN.put("Road damage", "damaged road");
        HAZARD_EN.put("Drain / manhole", "an open drain or manhole");
        HAZARD_EN.put("Electrical hazard", "an electrical hazard");
        HAZARD_EN.put("Tree / park", "a tree blocking the way");
        HAZARD_EN.put("Road roughness", "a rough patch");
    }

    static String hazardWarning(String language, String category, int metres) {
        if (isHindi(language)) {
            String name = HAZARD_HI.containsKey(category) ? HAZARD_HI.get(category) : "सड़क की समस्या";
            return "आगे करीब " + metres + " मीटर पर " + name + " है। धीरे चलें।";
        }
        String name = HAZARD_EN.containsKey(category) ? HAZARD_EN.get(category) : "a road problem";
        return "About " + metres + " metres ahead: " + name + ". Slow down.";
    }

    static String rideTitle(String language) { return isHindi(language) ? "राइड मोड चालू है" : "Ride mode is on"; }

    static String rideText(String language) {
        return isHindi(language)
                ? "तेज़ झटके पर अलर्ट के लिए सजग। रोकने के लिए बटन दबाएँ।"
                : "Watching for a crash and rough road. Tap Stop to turn off.";
    }

    static String countdownTitle(String language, String kind) {
        if ("test".equals(kind)) return isHindi(language) ? "परीक्षण: क्रैश अलर्ट" : "TEST: crash alert";
        if ("sos".equals(kind)) return isHindi(language) ? "मदद का संदेश भेजा जा रहा है" : "Sending a call for help";
        if ("check".equals(kind)) return isHindi(language) ? "क्या आप ठीक हैं?" : "Are you okay?";
        return isHindi(language) ? "क्या आपका एक्सीडेंट हुआ?" : "Were you in a crash?";
    }

    static String countdownText(String language, String kind, int seconds) {
        if ("test".equals(kind)) return isHindi(language) ? seconds + " सेकंड में परीक्षण अलर्ट (किसी को संदेश नहीं जाएगा)" : "Test alert in " + seconds + " s (no one will be messaged)";
        return isHindi(language)
                ? seconds + " सेकंड में आपके परिजनों को संदेश जाएगा। ठीक हों तो “मैं ठीक हूँ” दबाएँ।"
                : "Your contacts will be messaged in " + seconds + " s. If you are fine, tap “I'm OK”.";
    }

    static String imOk(String language) { return isHindi(language) ? "मैं ठीक हूँ" : "I'm OK"; }

    static String imSafe(String language) { return isHindi(language) ? "मैं सुरक्षित हूँ" : "I'm safe"; }

    static String sendSms(String language) { return isHindi(language) ? "SMS भेजें" : "Send SMS"; }

    static String sentTitle(String language, boolean test) {
        if (test) return isHindi(language) ? "परीक्षण पूरा" : "Test finished";
        return isHindi(language) ? "अलर्ट भेज दिया गया" : "Alert sent";
    }

    static String sentText(String language, boolean relayed) {
        if (relayed) return isHindi(language) ? "आपके परिजनों को आपकी लोकेशन भेजी जा रही है। सुरक्षित हों तो बटन दबाएँ।" : "Your contacts are getting your live location. Tap if you are safe.";
        return isHindi(language) ? "अपने आप संदेश नहीं जा सका। “SMS भेजें” दबाकर खुद भेजें।" : "We could not message them automatically. Tap “Send SMS” to send it yourself.";
    }

    static String smsText(String language, String name, String kind, double lat, double lng) {
        String maps = "https://maps.google.com/?q=" + lat + "," + lng;
        String who = (name == null || name.isEmpty()) ? null : name;
        if ("crash".equals(kind)) {
            return "सड़क साथी: " + (who == null ? "मेरा" : who + " का") + " एक्सीडेंट हुआ हो सकता है। मेरी लोकेशन: " + maps
                    + " | Sadak Saathi: I may have been in a road accident. My location: " + maps;
        }
        return "सड़क साथी: मुझे मदद चाहिए। मेरी लोकेशन: " + maps + " | Sadak Saathi: I need help. My location: " + maps;
    }

    static String liveText(String language, String url) {
        return "सड़क साथी: लाइव लोकेशन यहाँ देखें: " + url + " | Sadak Saathi: follow my live location here: " + url;
    }

    static String safeText(String language, String name) {
        String who = (name == null || name.isEmpty()) ? null : name;
        return "सड़क साथी: " + (who == null ? "मैं" : who) + " सुरक्षित हूँ, चिंता न करें। | Sadak Saathi: " + (who == null ? "I am" : who + " is") + " safe. Sorry for the scare.";
    }

    static String testSmsText(String language, String name, double lat, double lng) {
        String maps = "https://maps.google.com/?q=" + lat + "," + lng;
        String who = (name == null || name.isEmpty()) ? "Sadak Saathi" : name;
        return "सड़क साथी टेस्ट: यह सिर्फ़ जाँच है, कोई आपातकाल नहीं। (" + who + ") लोकेशन: " + maps
                + " | Sadak Saathi TEST: this is only a test, not an emergency. (" + who + ") Location: " + maps;
    }
}
