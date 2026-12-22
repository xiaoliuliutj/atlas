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

    default Map<String, String> capabilities() {
        return Collections.emptyMap();
    }
}
