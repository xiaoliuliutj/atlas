package com.atlas.cli;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * 适配包端到端夹具：差异脚本（约定表达不了的转换）+ 夹具 + 预期 + atlas check 核对 + 审核轮次。
 *
 * 写法：链根是方法调用 h.db()，解析器认不出返回类型；模型 RbLog 没有 TableName()。
 * 两者都由 `.atlas/adapters/holder-db.mjs` 归一化，内置 xorm 插件照常抽取。
 */
class AdaptationBundleTest {

    private static void write(Path root, String rel, String content) throws Exception {
        Path p = root.resolve(rel);
        Files.createDirectories(p.getParent());
        Files.writeString(p, content, StandardCharsets.UTF_8);
    }

    private static List<JsonNode> runAdapter(Path project) throws Exception {
        Path repo = Path.of("..").toAbsolutePath().normalize();
        Path adapter = repo.resolve("atlas-adapters/go/atlas-go.mjs");
        assumeTrue(Files.isRegularFile(adapter), "go adapter exists");
        assumeTrue(Files.isDirectory(repo.resolve("atlas-adapters/go/node_modules")), "go adapter deps installed");
        ProcessBuilder pb = new ProcessBuilder("node", adapter.toString());
        pb.directory(project.toFile());
        pb.environment().put("ATLAS_PROJECT", project.toString());
        pb.redirectError(ProcessBuilder.Redirect.INHERIT);
        Process p = pb.start();
        List<JsonNode> rows = new ArrayList<>();
        ObjectMapper om = new ObjectMapper();
        try (var br = new java.io.BufferedReader(new java.io.InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty()) continue;
                rows.add(om.readTree(line));
            }
        }
        assertEquals(0, p.waitFor(), "go adapter exits 0");
        return rows;
    }

    private static List<JsonNode> ofType(List<JsonNode> rows, String type) {
        List<JsonNode> out = new ArrayList<>();
        for (JsonNode r : rows) if (type.equals(r.path("type").asText())) out.add(r.path("data"));
        return out;
    }

    private static JsonNode component(List<JsonNode> rows, String kind, String name) {
        for (JsonNode c : ofType(rows, "component")) {
            if (kind.equals(c.path("kind").asText()) && name.equals(c.path("name").asText())) return c;
        }
        return null;
    }

    private static int lineOf(String source, String marker) {
        int idx = source.indexOf(marker);
        assertTrue(idx >= 0, "marker exists: " + marker);
        return source.substring(0, idx).split("\n", -1).length;
    }

    private static void writeJsonl(Path p, List<JsonNode> rows) throws Exception {
        Files.createDirectories(p.getParent());
        StringBuilder sb = new StringBuilder();
        for (JsonNode r : rows) sb.append(r.toString()).append('\n');
        Files.writeString(p, sb.toString(), StandardCharsets.UTF_8);
    }

    @Test
    void deltaScriptFixturesAndExpectations(@TempDir Path tmp) throws Exception {
        write(tmp, "go.mod", "module example.com/demo\n\ngo 1.19\n");
        String svc = """
                package services

                import (
                	"github.com/go-xorm/xorm"

                	"example.com/demo/models/dao"
                )

                type holder struct{}

                func (h holder) db() *xorm.Engine { return nil }

                func Query() {
                	var list []*dao.RbRobot
                	var logs []*dao.RbLog
                	h := holder{}
                	h.db().Table(dao.RbRobot{}).Where("id = ?", 1).Find(&list)
                	h.db().Table(dao.RbLog{}).Find(&logs)
                }
                """;
        write(tmp, "services/svc.go", svc);
        write(tmp, "models/dao/dao.go", """
                package dao

                type RbRobot struct{ Id int64 }

                func (t *RbRobot) TableName() string { return "rb_robot" }

                type RbLog struct{ Id int64 }
                """);
        write(tmp, ".atlas/adapters/holder-db.mjs", """
                export default {
                  apiVersion: 1,
                  id: 'holder-db',
                  rootType(site) {
                    const last = site.chain[site.chain.length - 1]
                    if (last && last.field === 'db') return { typeName: 'Engine', importSource: 'github.com/go-xorm/xorm' }
                    return null
                  },
                  modelTableName(spec) {
                    if (spec.typeName === 'RbLog') return 'rb_log'
                    return null
                  },
                }
                """);

        List<JsonNode> rows = runAdapter(tmp);

        // 差异脚本归一化后，内置 xorm 插件照常抽取
        assertNotNull(component(rows, "db", "Query · rb_robot"), "chain root typed by delta script");
        assertNotNull(component(rows, "db", "Query · rb_log"), "table name from delta script");
        assertEquals(0, ofType(rows, "unresolved").size(), "nothing unresolved");

        List<JsonNode> coverage = ofType(rows, "coverage");
        assertEquals(1, coverage.size(), "coverage emitted");
        int hits = coverage.get(0).path("conventions").get(0).path("hits").asInt();
        assertEquals(3, hits, "two rootType hits + one modelTableName hit");

        // 把适配器输出落成 atlas check 读的文件
        write(tmp, ".atlas/model/coverage.json", coverage.get(0).toString());
        writeJsonl(tmp.resolve(".atlas/facts/components.jsonl"), ofType(rows, "component"));
        writeJsonl(tmp.resolve(".atlas/facts/unresolved.jsonl"), ofType(rows, "unresolved"));
        write(tmp, ".atlas/expectations.yaml", """
                - id: holder-db
                  kind: script
                  expectHits: 3
                  basis: "两处 h.db() 链 + 一处 RbLog 表名"
                """);
        write(tmp, ".atlas/adapters/fixtures.json", """
                [
                  {"id": "rb-robot", "file": "services/svc.go", "line": %d, "expect": {"kind": "db", "table": "rb_robot"}},
                  {"id": "rb-log", "file": "services/svc.go", "line": %d, "expect": {"kind": "db", "table": "rb_log"}}
                ]
                """.formatted(lineOf(svc, ".Find(&list)"), lineOf(svc, ".Find(&logs)")));

        AtlasCheck check = new AtlasCheck();
        AtlasCheck.Result r = check.run(tmp);
        assertTrue(r.scanned);
        assertTrue(r.ok(), check.text(r));
        assertEquals(1, r.expectations.size());
        assertEquals(0, r.expectationMismatches);
        assertEquals(2, r.fixtures.size());
        assertEquals(0, r.fixtureFailures);
        assertEquals(0, r.unhandledCount);
        assertEquals(0, r.vetoes);
        assertTrue(r.vetoBudgetLeft());

        // 预期与实际不一致 → 不通过
        write(tmp, ".atlas/expectations.yaml", """
                - id: holder-db
                  kind: script
                  expectHits: 5
                  basis: "故意写错"
                """);
        AtlasCheck.Result wrong = check.run(tmp);
        assertEquals(1, wrong.expectationMismatches);
        assertFalse(wrong.ok());

        // 夹具不匹配 → 不通过
        write(tmp, ".atlas/adapters/fixtures.json", """
                [
                  {"id": "rb-robot", "file": "services/svc.go", "line": %d, "expect": {"kind": "db", "table": "rb_wrong"}}
                ]
                """.formatted(lineOf(svc, ".Find(&list)")));
        AtlasCheck.Result badFixture = check.run(tmp);
        assertEquals(1, badFixture.fixtureFailures);
        assertFalse(badFixture.ok());

        // 审核：最多驳回一次，第二次放行并标出未处理项
        check.record(tmp, "veto", "预期命中数与实际不符");
        AtlasCheck.Result afterVeto = check.run(tmp);
        assertEquals(1, afterVeto.vetoes);
        assertFalse(afterVeto.vetoBudgetLeft());
        check.record(tmp, "pass", "第二次放行");
        check.markUnhandled(tmp, afterVeto);
        assertTrue(Files.isRegularFile(tmp.resolve(".atlas/unhandled.json")));
        assertTrue(Files.isRegularFile(tmp.resolve(".atlas/unhandled.md")));
        assertTrue(check.text(afterVeto).contains("驳回次数已用完"));
    }
}
