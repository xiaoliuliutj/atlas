package com.atlas.cli;

import com.atlas.server.AtlasService;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.FunctionalChange;
import com.atlas.spi.model.VirtualRef;
import com.atlas.store.AtlasStore;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 原有能力（迁自 bizctx v0.1）：文件卡 / 变更链 / 虚索引 / 影响面 / 历史 / 导出。
 */
class LegacyFeaturesTest {

    @Test
    void legacyFeaturesWorkOnSample() throws Exception {
        Path sample = Path.of("..", "atlas-demo", "sample-mixed").toAbsolutePath().normalize();
        new ScanRunner().run(sample);
        AtlasStore store = new AtlasStore(sample);

        // sample 不是 git 仓库 → 实现级变更为空，不报错
        assertEquals(0, store.loadCommits().size());
        // 文件卡草稿已写入 .atlas/cards/files
        Path cardsDir = sample.resolve(".atlas/cards/files");
        assertTrue(Files.isDirectory(cardsDir));
        try (var s = Files.list(cardsDir)) {
            assertTrue(s.findAny().isPresent(), "card drafts written");
        }

        AtlasService svc = AtlasService.load(sample);
        List<Map<String, Object>> cards = svc.cardsList();
        assertFalse(cards.isEmpty());
        String file = String.valueOf(cards.get(0).get("file"));
        Map<String, Object> card = svc.card(file);
        assertNotNull(card);
        assertFalse(((List<?>) card.get("functions")).isEmpty());

        CodeEntity method = svc.graph().entities.stream()
                .filter(e -> "method".equals(e.kind)).findFirst().orElseThrow();
        String methodFile = AtlasStore.fileOfLocation(method.location);
        Map<String, Object> hist = svc.history(method.id);
        assertNotNull(hist);
        assertEquals(methodFile, hist.get("file"));
        Map<String, Object> imp = svc.impact(method.id, 3);
        assertNotNull(imp);
        assertTrue(((Number) imp.get("nodeCount")).intValue() >= 1);

        // 功能级变更 + 虚索引（真相源 YAML，可提交）
        FunctionalChange fc = new FunctionalChange();
        fc.id = "ch-test";
        fc.title = "测试功能变更";
        fc.intent = "验证变更链";
        fc.files = new ArrayList<>(List.of(methodFile));
        fc.createdAt = Instant.now().toString();
        store.saveFunctionalChanges(new ArrayList<>(List.of(fc)));
        VirtualRef vr = new VirtualRef();
        vr.id = "vr-test";
        vr.kind = "concept";
        vr.from = method.id;
        vr.to = methodFile;
        vr.label = "测试概念";
        store.saveVirtualRefs(new ArrayList<>(List.of(vr)));

        AtlasService svc2 = AtlasService.load(sample);
        assertEquals(1, svc2.functionalChanges().size());
        assertEquals(1, svc2.virtualRefs().size());
        @SuppressWarnings("unchecked")
        Map<String, Object> h2 = svc2.history(method.id);
        assertEquals(1, ((List<?>) h2.get("changes")).size());
        @SuppressWarnings("unchecked")
        Map<String, Object> rel = svc2.related(method.id);
        assertEquals(1, ((List<?>) rel.get("refs")).size());
        assertTrue(svc2.exportMarkdown().contains("星图 Atlas 概览"));
        assertTrue(svc2.changesView().containsKey("commits"));

        // 清理，避免污染后续测试
        store.saveFunctionalChanges(new ArrayList<>());
        store.saveVirtualRefs(new ArrayList<>());
    }
}
