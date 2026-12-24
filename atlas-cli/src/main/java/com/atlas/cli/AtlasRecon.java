package com.atlas.cli;

import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.config.Overrides;
import com.atlas.store.AtlasStore;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 侦察：运行外部语言适配器（ATLAS_RECON=1），收集调用点聚类、候选和未解决项，写入 .atlas/recon.json。
 * 给 AI 层的分析者看：这个项目的调用点长什么样、哪些形状还没被认领。
 */
public class AtlasRecon {

    public static class Result {
        public Path file;
        public int clusters;
        public int callPoints;
        public int candidates;
        public int unresolved;
        public List<String> adapters = new ArrayList<>();
        /** 数量最大的几个聚类（只用于命令行展示） */
        public List<JsonNode> top = new ArrayList<>();
    }

    private static final int TOP = 5;
    private static final ObjectMapper JSON = AtlasStore.jsonCompact();

    public Result run(Path projectRoot) throws IOException {
        Path root = projectRoot.toAbsolutePath().normalize();
        AtlasStore store = new AtlasStore(root);
        AtlasConfig config = store.readConfig();
        Overrides overrides = store.readOverrides();
        List<String> commands = config.adapters == null || config.adapters.external == null
                ? List.of() : config.adapters.external;

        List<JsonNode> clusters = new ArrayList<>();
        List<JsonNode> unresolved = new ArrayList<>();
        List<String> adapters = new ArrayList<>();
        for (String cmd : commands) {
            if (cmd == null || cmd.isBlank()) continue;
            adapters.add(cmd);
            runAdapter(root, cmd, config, overrides, clusters, unresolved);
        }
        if (adapters.isEmpty()) {
            throw new IOException("没有配置外部语言适配器（.atlas/config.yaml 的 adapters.external），无法侦察调用点");
        }

        List<JsonNode> candidates = new ArrayList<>();
        List<JsonNode> others = new ArrayList<>();
        for (JsonNode u : unresolved) {
            ("candidate".equals(u.path("kind").asText()) ? candidates : others).add(u);
        }

        Map<String, Object> doc = new LinkedHashMap<>();
        doc.put("generatedAt", Instant.now().toString());
        doc.put("project", projectName(root, config));
        doc.put("adapters", adapters);
        doc.put("clusters", clusters);
        doc.put("candidates", candidates);
        doc.put("unresolved", others);

        Path file = store.atlasDir().resolve("recon.json");
        Files.createDirectories(file.getParent());
        AtlasStore.json().writeValue(file.toFile(), doc);

        Result r = new Result();
        r.file = file;
        r.clusters = clusters.size();
        for (JsonNode c : clusters) r.callPoints += c.path("count").asInt(0);
        r.candidates = candidates.size();
        r.unresolved = others.size();
        r.adapters = adapters;
        for (int i = 0; i < Math.min(TOP, clusters.size()); i++) r.top.add(clusters.get(i));
        return r;
    }

    private static String projectName(Path root, AtlasConfig config) {
        if (config.project != null && config.project.name != null && !config.project.name.isBlank()) {
            return config.project.name;
        }
        return root.getFileName() == null ? "project" : root.getFileName().toString();
    }

    private static void runAdapter(Path root, String cmd, AtlasConfig config, Overrides overrides,
                                   List<JsonNode> clusters, List<JsonNode> unresolved) throws IOException {
        ProcessBuilder pb = new ProcessBuilder(Arrays.asList(cmd.trim().split("\\s+")));
        pb.directory(root.toFile());
        pb.environment().put("ATLAS_PROJECT", root.toString());
        pb.environment().put("ATLAS_RECON", "1");
        if (config.go != null && config.go.extraRoots != null && !config.go.extraRoots.isEmpty()) {
            pb.environment().put("ATLAS_EXTRA_ROOTS", JSON.writeValueAsString(config.go.extraRoots));
        }
        if (overrides != null && overrides.constants != null && !overrides.constants.isEmpty()) {
            pb.environment().put("ATLAS_EXTERNAL_CONSTANTS", JSON.writeValueAsString(overrides.constants));
        }
        pb.redirectError(ProcessBuilder.Redirect.INHERIT);

        Process p;
        try {
            p = pb.start();
        } catch (IOException e) {
            throw new IOException("外部适配器无法启动: " + cmd + "（" + e.getMessage() + "）");
        }
        try (BufferedReader br = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty()) continue;
                JsonNode row;
                try {
                    row = JSON.readTree(line);
                } catch (IOException e) {
                    p.destroyForcibly();
                    throw new IOException("外部适配器输出不是 JSON: " + cmd + " → " + line, e);
                }
                switch (row.path("type").asText("")) {
                    case "recon" -> clusters.add(row.path("data"));
                    case "unresolved" -> unresolved.add(row.path("data"));
                    default -> {
                    }
                }
            }
        } catch (IOException e) {
            p.destroyForcibly();
            throw e;
        }
        int code;
        try {
            code = p.waitFor();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("侦察被中断", e);
        }
        if (code != 0) throw new IOException("外部适配器退出码 " + code + ": " + cmd);
    }
}
