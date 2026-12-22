package com.atlas.cli;

import com.atlas.contract.FlowDetailDto;
import com.atlas.contract.FlowGraphDto;
import com.atlas.contract.FlowSummaryDto;
import com.atlas.contract.OverviewDto;
import com.atlas.server.AtlasService;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.LanguageStat;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 用 atlas-demo/sample-mixed（Java/Spring + TS/Vue/Python 混合语言夹具）验证整条流水线。
 */
class SampleMixedTest {

    @Test
    void scanMixedFixture() throws Exception {
        Path sample = Path.of("..", "atlas-demo", "sample-mixed").toAbsolutePath().normalize();
        assertTrue(Files.isDirectory(sample), "fixture exists: " + sample);

        ScanRunner.ScanSummary s = new ScanRunner().run(sample);
        assertEquals("sample-mixed", s.project);
        assertTrue(s.entities > 20, "entities=" + s.entities);

        Map<String, LanguageStat> byLang = new HashMap<>();
        for (LanguageStat ls : s.languages) byLang.put(ls.lang, ls);
        assertNotNull(byLang.get("java"));
        assertEquals(0, byLang.get("java").unparsed, "all java parsed");
        assertTrue(byLang.get("java").parsed > 0);
        assertEquals(1, byLang.get("typescript").unparsed, "ts counted as unparsed");
        assertEquals(1, byLang.get("vue").unparsed, "vue counted as unparsed");
        assertEquals(1, byLang.get("python").unparsed, "python counted as unparsed");

        AtlasService svc = AtlasService.load(sample);
        OverviewDto ov = svc.overview();
        assertTrue(ov.componentsByKind.getOrDefault("gateway", 0) >= 1, "gateway: " + ov.componentsByKind);
        assertTrue(ov.componentsByKind.getOrDefault("rpc", 0) >= 1, "rpc: " + ov.componentsByKind);
        assertTrue(ov.componentsByKind.getOrDefault("db", 0) >= 4, "db: " + ov.componentsByKind);
        assertTrue(ov.componentsByKind.getOrDefault("mq", 0) >= 2, "mq: " + ov.componentsByKind);
        assertTrue(ov.componentsByKind.getOrDefault("scheduler", 0) >= 1, "scheduler: " + ov.componentsByKind);
        assertTrue(ov.componentsByKind.getOrDefault("http_endpoint", 0) >= 3, "http: " + ov.componentsByKind);

        List<FlowSummaryDto> flows = svc.listFlows(null, null, null, null);

        FlowSummaryDto create = findByTrigger(flows, "POST /orders/create");
        assertTrue(create.name.contains("创建订单"), "flow name from @Operation: " + create.name);
        FlowDetailDto createDetail = svc.getFlowDetail(create.id);
        assertTrue(createDetail.entities.size() >= 3, "controller + app + domain, got " + createDetail.entities.size());
        Set<String> kinds = createDetail.components.stream().map(c -> c.kind).collect(Collectors.toSet());
        assertTrue(kinds.contains("rpc"), "rpc component in flow: " + kinds);
        assertTrue(kinds.contains("db"), "db component in flow: " + kinds);
        assertTrue(kinds.contains("mq"), "mq producer component in flow: " + kinds);

        FlowSummaryDto get = findByTrigger(flows, "GET /orders/{id}");
        FlowDetailDto getDetail = svc.getFlowDetail(get.id);
        assertTrue(getDetail.components.stream().anyMatch(c -> "db".equals(c.kind)), "query flow -> db");

        FlowSummaryDto mq = flows.stream()
                .filter(f -> "mq".equals(f.kind) && f.trigger.contains("order-paid"))
                .findFirst().orElseThrow();
        assertTrue(svc.getFlowDetail(mq.id).entities.size() >= 2, "listener -> app service");

        FlowSummaryDto sch = flows.stream()
                .filter(f -> "scheduler".equals(f.kind))
                .findFirst().orElseThrow();
        assertTrue(svc.getFlowDetail(sch.id).components.stream().anyMatch(c -> "db".equals(c.kind)));

        List<Component> gateways = svc.components("gateway", null);
        assertFalse(gateways.isEmpty());
        assertEquals("order-route", gateways.get(0).attributes.get("routeId"));

        FlowSummaryDto createV2 = findByTrigger(flows, "POST /orders/createV2");
        FlowGraphDto partial = svc.flowGraph(List.of(create.id, createV2.id));
        assertFalse(partial.sharedNodeIds.isEmpty(), "two entries sharing app method must produce shared nodes");
        assertTrue(partial.nodes.stream().anyMatch(n -> n.shared && n.name != null && n.name.contains("createOrder")),
                "shared node should be OrderAppService.createOrder");

        FlowGraphDto all = svc.flowGraph(List.of());
        assertTrue(all.nodes.size() >= partial.nodes.size());
    }

    private FlowSummaryDto findByTrigger(List<FlowSummaryDto> flows, String trigger) {
        return flows.stream().filter(f -> trigger.equals(f.trigger)).findFirst()
                .orElseThrow(() -> new AssertionError("flow not found: " + trigger + " in " + flows.stream().map(f -> f.trigger).toList()));
    }
}
