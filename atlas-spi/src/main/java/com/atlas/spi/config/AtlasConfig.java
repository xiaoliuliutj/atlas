package com.atlas.spi.config;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public class AtlasConfig {
    public int version = 0;
    public Project project = new Project();
    public List<String> languages = new ArrayList<>(List.of("auto"));
    public List<String> frameworks = new ArrayList<>(List.of("auto"));
    public Adapters adapters = new Adapters();
    public Scan scan = new Scan();
    public Server server = new Server();
    public Ai ai = new Ai();
    public Go go = new Go();

    public static class Project {
        public String name = "";
        public String build = "auto";
    }

    public static class Adapters {
        public List<String> external = new ArrayList<>();
    }

    public static class Scan {
        public List<String> roots = new ArrayList<>(List.of("."));
        public List<String> exclude = new ArrayList<>(List.of(
                "**/target/**", "**/build/**", "**/generated/**", "**/*Test.java",
                "**/node_modules/**", "**/.git/**", "**/.atlas/**"));
    }

    public static class Server {
        public String host = "127.0.0.1";
        public int port = 47890;
    }

    public static class Ai {
        public boolean enabled = false;
        public String provider = "";
        public String promptVersion = "";
        public String baseUrl = "";
        public String model = "";
        public String apiKeyEnv = "ATLAS_AI_API_KEY";
    }

    public static class Go {
        /** 额外源码根（go.work / replace 之外的本地模块目录，用于解析跨项目常量/前缀） */
        public List<String> extraRoots = new ArrayList<>();
    }

    public static AtlasConfig defaults() {
        return new AtlasConfig();
    }

    public static List<String> defaultExcludes() {
        return new ArrayList<>(Arrays.asList(
                "**/target/**", "**/build/**", "**/generated/**", "**/*Test.java",
                "**/node_modules/**", "**/.git/**", "**/.atlas/**"));
    }
}
