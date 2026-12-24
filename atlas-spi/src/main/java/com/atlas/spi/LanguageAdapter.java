package com.atlas.spi;

import com.atlas.spi.model.FactBatch;

import java.util.Collections;
import java.util.Map;

/**
 * 语言适配器 SPI：新增语言只需实现本接口并注册（JVM 内 ServiceLoader，或外部子进程 JSONL 协议）。
 * 产出与语言无关的统一事实 schema（CodeEntity / RawEdge / RawCall）。
 */
public interface LanguageAdapter {
    String id();

    boolean detect(ProjectContext ctx);

    FactBatch parse(ProjectContext ctx);

    /**
     * 语言自身的默认分层/角色规则（可选）：把该语言的约定（目录、注解、命名等）翻译成通用的
     * layer / role / flowRole，核心层不感知任何语言特性。
     */
    default void classify(ProjectContext ctx, FactBatch facts) {
    }

    default Map<String, String> capabilities() {
        return Collections.emptyMap();
    }
}
