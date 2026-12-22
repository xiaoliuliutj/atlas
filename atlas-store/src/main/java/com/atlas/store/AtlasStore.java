package com.atlas.store;

import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.config.Overrides;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.GraphModel;
import com.atlas.spi.model.RawEdge;
import com.atlas.spi.model.Resource;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.dataformat.yaml.YAMLGenerator;
import com.fasterxml.jackson.dataformat.yaml.YAMLMapper;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * .atlas 目录读写：config.yaml / overrides.yaml（YAML），facts/*.jsonl 与 model/*.json（JSON）。
 */
public class AtlasStore {
    private final Path root;
    private final Path atlasDir;
    private static final ObjectMapper JSON = new ObjectMapper().enable(SerializationFeature.INDENT_OUTPUT);
    private static final ObjectMapper JSONL = new ObjectMapper();
    private static final YAMLMapper YAML = YAMLMapper.builder()
            .disable(YAMLGenerator.Feature.WRITE_DOC_START_MARKER)
            .build();

    public AtlasStore(Path projectRoot) {
        this.root = projectRoot.toAbsolutePath().normalize();
        this.atlasDir = root.resolve(".atlas");
    }

    public Path root() {
        return root;
    }

    public Path atlasDir() {
        return atlasDir;
    }

    public AtlasConfig readConfig() {
        Path p = atlasDir.resolve("config.yaml");
        if (!Files.exists(p)) return AtlasConfig.defaults();
        try {
            AtlasConfig cfg = YAML.readValue(p.toFile(), AtlasConfig.class);
            return cfg == null ? AtlasConfig.defaults() : cfg;
        } catch (Exception e) {
            return AtlasConfig.defaults();
        }
    }

    public Overrides readOverrides() {
        Path p = atlasDir.resolve("overrides.yaml");
        if (!Files.exists(p)) return new Overrides();
        try {
            Overrides ov = YAML.readValue(p.toFile(), Overrides.class);
            return ov == null ? new Overrides() : ov;
        } catch (Exception e) {
            return new Overrides();
        }
    }

    public void init() throws IOException {
        Files.createDirectories(atlasDir.resolve("facts"));
        Files.createDirectories(atlasDir.resolve("model"));
        Path cfg = atlasDir.resolve("config.yaml");
        if (!Files.exists(cfg)) {
            YAML.writeValue(cfg.toFile(), AtlasConfig.defaults());
        }
        Path ov = atlasDir.resolve("overrides.yaml");
        if (!Files.exists(ov)) {
            YAML.writeValue(ov.toFile(), new Overrides());
        }
        Path gi = atlasDir.resolve(".gitignore");
        if (!Files.exists(gi)) {
            Files.writeString(gi, "facts/\nmodel/\n", StandardCharsets.UTF_8);
        }
    }

    public void writeAll(GraphModel graph, List<Flow> flows, FactBatch facts) throws IOException {
        Files.createDirectories(atlasDir.resolve("facts"));
        Files.createDirectories(atlasDir.resolve("model"));

        writeJsonl(atlasDir.resolve("facts/entities.jsonl"), graph.entities);
        writeJsonl(atlasDir.resolve("facts/edges.jsonl"), graph.edges);
        writeJsonl(atlasDir.resolve("facts/components.jsonl"), graph.components);
        writeJsonl(atlasDir.resolve("facts/resources.jsonl"), graph.resources);
        if (facts != null) {
            writeJsonl(atlasDir.resolve("facts/calls.jsonl"), facts.calls);
            writeJsonl(atlasDir.resolve("facts/files.jsonl"), facts.files);
        }

        JSON.writeValue(atlasDir.resolve("model/graph.json").toFile(), graph);
        JSON.writeValue(atlasDir.resolve("model/flows.json").toFile(), flows);

        Map<String, Object> index = new LinkedHashMap<>();
        index.put("version", "0");
        index.put("project", graph.project);
        index.put("generatedAt", graph.generatedAt);
        index.put("entities", graph.entities.size());
        index.put("flows", flows.size());
        index.put("components", graph.components.size());
        index.put("resources", graph.resources.size());
        index.put("stats", graph.stats);
        JSON.writeValue(atlasDir.resolve("model/index.json").toFile(), index);
    }

    private void writeJsonl(Path p, List<?> items) throws IOException {
        StringBuilder sb = new StringBuilder();
        if (items != null) {
            for (Object o : items) {
                sb.append(JSONL.writeValueAsString(o)).append('\n');
            }
        }
        Files.writeString(p, sb.toString(), StandardCharsets.UTF_8);
    }

    public GraphModel loadGraph() throws IOException {
        Path p = atlasDir.resolve("model/graph.json");
        if (!Files.exists(p)) {
            throw new IOException("未找到 .atlas/model/graph.json，请先运行: atlas scan");
        }
        return JSON.readValue(p.toFile(), GraphModel.class);
    }

    public List<Flow> loadFlows() throws IOException {
        Path p = atlasDir.resolve("model/flows.json");
        if (!Files.exists(p)) {
            throw new IOException("未找到 .atlas/model/flows.json，请先运行: atlas scan");
        }
        return JSON.readValue(p.toFile(), new TypeReference<List<Flow>>() {
        });
    }

    public static ObjectMapper json() {
        return JSON;
    }

    public static ObjectMapper jsonCompact() {
        return JSONL;
    }
}
