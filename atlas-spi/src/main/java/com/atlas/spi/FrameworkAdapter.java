package com.atlas.spi;

import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.FrameworkResult;

import java.util.List;

/**
 * 框架适配器 SPI：把语言适配器产出的原始事实映射成标准通用组件（gateway / http_endpoint / rpc / db / mq / scheduler ...）。
 */
public interface FrameworkAdapter {
    String id();

    List<String> languages();

    boolean detect(ProjectContext ctx, FactBatch facts);

    FrameworkResult extract(ProjectContext ctx, FactBatch facts);
}
