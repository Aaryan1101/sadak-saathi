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
}
