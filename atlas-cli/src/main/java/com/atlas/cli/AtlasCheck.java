package com.atlas.cli;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.dataformat.yaml.YAMLMapper;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 适配包核对：预期命中数对照实际、夹具、未处理项、审核轮次。
 * 只取证和比对，不做判断；判断由审核者（AI）和人做。
 *
 * 适配包（都在项目里，可提交）：
 *   .atlas/expectations.yaml        每条约定 / 脚本的预期命中数与依据
 *   .atlas/adapters/fixtures.json   夹具：真实调用点 + 期望结果
 *   .atlas/review.json              审核记录（pass / veto），最多驳回一次
 */
public class AtlasCheck {

    /** 审核者最多驳回一次；第二次必须放行，并把未处理成功的标出来 */
    public static final int MAX_VETOES = 1;

    public static class Expectation {
        public String id;
        public String kind;
        public String cluster;
        public Integer expectHits;
        public String basis;
    }

    public static class Fixture {
        public String id;
        public String file;
        public int line;
        public Map<String, Object> expect;
    }

    public static class ReviewRound {
        public String verdict;
        public String note;
        public String at;
    }

    public static class Review {
        public List<ReviewRound> rounds = new ArrayList<>();
    }

    public static class Result {
        public boolean scanned;
        /** {id, kind, expected, actual, status} */
        public final List<Map<String, Object>> expectations = new ArrayList<>();
        /** {id, status, detail} */
        public final List<Map<String, Object>> fixtures = new ArrayList<>();
        /** {kind, count, samples} */
        public final List<Map<String, Object>> unhandled = new ArrayList<>();
        public int expectationMismatches;
        public int fixtureFailures;
        public int unhandledCount;
        public int vetoes;
        public int annotations;
        public int staleAnnotations;
        /** {kind, target, name} */
        public final List<Map<String, Object>> stale = new ArrayList<>();

        public boolean vetoBudgetLeft() {
            return vetoes < MAX_VETOES;
        }

        public boolean ok() {
            return scanned && expectationMismatches == 0 && fixtureFailures == 0;
        }
    }

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final YAMLMapper YAML = YAMLMapper.builder()
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
            .build();

    public Result run(Path root) throws IOException {
        Result r = new Result();
        Path atlas = root.resolve(".atlas");

        // 1) 预期 vs 实际命中数
        Map<String, Integer> hits = new LinkedHashMap<>();
        Path coverage = atlas.resolve("model/coverage.json");
        r.scanned = Files.isRegularFile(coverage);
        if (r.scanned) {
            for (JsonNode c : JSON.readTree(coverage.toFile()).path("conventions")) {
                hits.put(c.path("kind").asText() + "|" + c.path("id").asText(), c.path("hits").asInt());
            }
        }
        Path expectations = atlas.resolve("expectations.yaml");
        if (Files.isRegularFile(expectations)) {
            List<Expectation> list = YAML.readValue(expectations.toFile(), new TypeReference<List<Expectation>>() {
            });
            for (Expectation e : list) {
                if (e == null || e.id == null || e.kind == null || e.expectHits == null) continue;
                int actual = hits.getOrDefault(e.kind + "|" + e.id, 0);
                boolean same = e.expectHits == actual;
                if (!same) r.expectationMismatches += 1;
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("id", e.id);
                row.put("kind", e.kind);
                row.put("expected", e.expectHits);
                row.put("actual", actual);
                row.put("status", same ? "ok" : "mismatch");
                if (e.cluster != null) row.put("cluster", e.cluster);
                if (e.basis != null) row.put("basis", e.basis);
                r.expectations.add(row);
            }
        }

        // 2) 夹具：真实调用点上的结果是否符合期望
        Path fixtures = atlas.resolve("adapters/fixtures.json");
        if (Files.isRegularFile(fixtures)) {
            List<Fixture> list = JSON.readValue(fixtures.toFile(), new TypeReference<List<Fixture>>() {
            });
            List<JsonNode> components = readJsonl(atlas.resolve("facts/components.jsonl"));
            for (Fixture f : list) {
                if (f == null || f.id == null || f.file == null || f.expect == null) continue;
                String problem = checkFixture(f, components);
                if (problem != null) r.fixtureFailures += 1;
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("id", f.id);
                row.put("status", problem == null ? "ok" : "failed");
                row.put("detail", problem == null ? "" : problem);
                r.fixtures.add(row);
            }
        }

        // 3) 未处理项：解析不了的形状，按种类归并
        Map<String, List<String>> groups = new LinkedHashMap<>();
        for (JsonNode u : readJsonl(atlas.resolve("facts/unresolved.jsonl"))) {
            String baseKind = u.path("kind").asText("");
            String shape = u.path("shape").asText("");
            String kind = shape.isEmpty() ? baseKind : baseKind + ":" + shape;
            String sample = u.path("file").asText("") + ":" + u.path("line").asInt(0) + " " + u.path("expression").asText("");
            groups.computeIfAbsent(kind, k -> new ArrayList<>()).add(sample.trim());
            r.unhandledCount += 1;
        }
        for (Map.Entry<String, List<String>> en : groups.entrySet()) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("kind", en.getKey());
            row.put("count", en.getValue().size());
            row.put("samples", en.getValue().subList(0, Math.min(3, en.getValue().size())));
            r.unhandled.add(row);
        }

        // 4) 审核轮次
        Review review = readReview(root);
        for (ReviewRound round : review.rounds) {
            if ("veto".equalsIgnoreCase(round.verdict)) r.vetoes += 1;
        }

        // 5) 语义标注是否过期：按当前代码重算证据哈希
        AtlasSemantics.Stale stale = AtlasSemantics.stale(root);
        r.annotations = stale.total;
        r.staleAnnotations = stale.items.size();
        r.stale.addAll(stale.items);
        return r;
    }

    /** 记录一次审核结论（pass / veto） */
    public void record(Path root, String verdict, String note) throws IOException {
        Review review = readReview(root);
        ReviewRound round = new ReviewRound();
        round.verdict = verdict;
        round.note = note == null ? "" : note;
        round.at = Instant.now().toString();
        review.rounds.add(round);
        Path p = root.resolve(".atlas/review.json");
        Files.createDirectories(p.getParent());
        JSON.writerWithDefaultPrettyPrinter().writeValue(p.toFile(), review);
    }

    /** 把未处理成功的形状写成清单（第二次放行时用） */
    public void markUnhandled(Path root, Result r) throws IOException {
        Path dir = root.resolve(".atlas");
        Files.createDirectories(dir);
        Map<String, Object> doc = new LinkedHashMap<>();
        doc.put("generatedAt", Instant.now().toString());
        doc.put("vetoes", r.vetoes);
        doc.put("unhandledCount", r.unhandledCount);
        doc.put("groups", r.unhandled);
        JSON.writerWithDefaultPrettyPrinter().writeValue(dir.resolve("unhandled.json").toFile(), doc);

        StringBuilder sb = new StringBuilder();
        sb.append("# 未处理项\n\n");
        sb.append("共 ").append(r.unhandledCount).append(" 项，").append(r.unhandled.size()).append(" 类。\n\n");
        for (Map<String, Object> g : r.unhandled) {
            sb.append("- ").append(g.get("kind")).append(" × ").append(g.get("count")).append("\n");
            for (Object s : (List<?>) g.get("samples")) sb.append("  - `").append(s).append("`\n");
        }
        Files.writeString(dir.resolve("unhandled.md"), sb.toString(), StandardCharsets.UTF_8);
    }

    public String text(Result r) {
        StringBuilder sb = new StringBuilder();
        sb.append("适配包核对");
        if (!r.scanned) sb.append("  （没有 coverage.json，先运行 atlas scan）");
        sb.append("\n");
        sb.append("  预期 ").append(r.expectations.size()).append(" 条（不一致 ").append(r.expectationMismatches)
                .append("）| 夹具 ").append(r.fixtures.size()).append(" 条（失败 ").append(r.fixtureFailures)
                .append("）| 未处理 ").append(r.unhandledCount).append(" 项 | 审核：已驳回 ").append(r.vetoes)
                .append(" 次（上限 ").append(MAX_VETOES).append("）| 语义标注 ").append(r.annotations)
                .append(" 条（过期 ").append(r.staleAnnotations).append("）\n");
        for (Map<String, Object> e : r.expectations) {
            sb.append("  预期  ").append(e.get("kind")).append(":").append(e.get("id")).append("  ")
                    .append(e.get("expected")).append(" / ").append(e.get("actual")).append("  ")
                    .append(e.get("status")).append("\n");
        }
        for (Map<String, Object> f : r.fixtures) {
            sb.append("  夹具  ").append(f.get("id")).append("  ").append(f.get("status"));
            if (!"".equals(f.get("detail"))) sb.append("  ").append(f.get("detail"));
            sb.append("\n");
        }
        for (Map<String, Object> g : r.unhandled) {
            sb.append("  未处理  ").append(g.get("kind")).append(" × ").append(g.get("count"));
            List<?> samples = (List<?>) g.get("samples");
            if (!samples.isEmpty()) sb.append("  ").append(samples.get(0));
            sb.append("\n");
        }
        for (Map<String, Object> s : r.stale) {
            sb.append("  过期标注  ").append(s.get("kind")).append(" ").append(s.get("target")).append("  ").append(s.get("name")).append("\n");
        }
        if (!r.vetoBudgetLeft()) {
            sb.append("  审核  驳回次数已用完：本次必须放行，未处理成功的形状用 --mark-unhandled 标出来\n");
        }
        sb.append(r.ok() ? "结论：通过\n" : "结论：不通过（预期不一致 " + r.expectationMismatches + " 条，夹具失败 " + r.fixtureFailures + " 条）\n");
        return sb.toString();
    }

    public String json(Result r) throws IOException {
        Map<String, Object> doc = new LinkedHashMap<>();
        doc.put("scanned", r.scanned);
        doc.put("ok", r.ok());
        doc.put("expectationMismatches", r.expectationMismatches);
        doc.put("fixtureFailures", r.fixtureFailures);
        doc.put("unhandledCount", r.unhandledCount);
        doc.put("vetoes", r.vetoes);
        doc.put("vetoBudgetLeft", r.vetoBudgetLeft());
        doc.put("annotations", r.annotations);
        doc.put("staleAnnotations", r.staleAnnotations);
        doc.put("stale", r.stale);
        doc.put("expectations", r.expectations);
        doc.put("fixtures", r.fixtures);
        doc.put("unhandled", r.unhandled);
        return JSON.writeValueAsString(doc);
    }

    private Review readReview(Path root) throws IOException {
        Path p = root.resolve(".atlas/review.json");
        if (!Files.isRegularFile(p)) return new Review();
        Review review = JSON.readValue(p.toFile(), Review.class);
        if (review == null || review.rounds == null) return new Review();
        return review;
    }

    private static List<JsonNode> readJsonl(Path p) throws IOException {
        List<JsonNode> out = new ArrayList<>();
        if (!Files.isRegularFile(p)) return out;
        for (String line : Files.readAllLines(p, StandardCharsets.UTF_8)) {
            String s = line.trim();
            if (s.isEmpty()) continue;
            out.add(JSON.readTree(s));
        }
        return out;
    }

    /** 返回 null 表示通过，否则返回不匹配的原因 */
    private static String checkFixture(Fixture f, List<JsonNode> components) {
        String wantKind = String.valueOf(f.expect.getOrDefault("kind", ""));
        for (JsonNode c : components) {
            if (!wantKind.isEmpty() && !wantKind.equals(c.path("kind").asText())) continue;
            if (!atLine(c, f.file, f.line)) continue;
            JsonNode attrs = c.path("attributes");
            for (Map.Entry<String, Object> en : f.expect.entrySet()) {
                String key = en.getKey();
                if ("kind".equals(key)) continue;
                String want = String.valueOf(en.getValue());
                switch (key) {
                    case "table" -> {
                        boolean found = false;
                        for (JsonNode t : attrs.path("tables")) if (want.equals(t.asText())) found = true;
                        if (!found) return "tables 不含 " + want;
                    }
                    case "handler" -> {
                        String h = attrs.path("handlerEntityId").asText("");
                        if (!h.endsWith(want)) return "handler 不是 " + want + "（实际 " + h + "）";
                    }
                    case "name" -> {
                        if (!want.equals(c.path("name").asText())) return "name 不是 " + want;
                    }
                    default -> {
                        if (!want.equals(attrs.path(key).asText())) return key + " 不是 " + want + "（实际 " + attrs.path(key).asText() + "）";
                    }
                }
            }
            return null;
        }
        return "在 " + f.file + ":" + f.line + " 没有找到 " + (wantKind.isEmpty() ? "组件" : wantKind);
    }

    private static boolean atLine(JsonNode component, String file, int line) {
        JsonNode ev = component.path("evidence");
        if (ev.isArray() && !ev.isEmpty()) {
            for (JsonNode e : ev) {
                if (file.equals(e.path("file").asText()) && e.path("line").asInt(-1) == line) return true;
            }
        }
        return component.path("location").asText("").equals(file + ":" + line);
    }
}
