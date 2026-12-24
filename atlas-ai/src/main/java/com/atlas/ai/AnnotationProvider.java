package com.atlas.ai;

import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.model.AiAnnotations;

import java.nio.file.Path;
import java.util.Map;

/** AI 语义层 provider 接口：输入语言无关的包级摘要，输出契约风格的语义标注。 */
public interface AnnotationProvider {

    String id();

    AiAnnotations annotate(Path projectRoot, Map<String, Object> summary, AtlasConfig config) throws Exception;
}
