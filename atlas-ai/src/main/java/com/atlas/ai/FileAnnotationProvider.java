package com.atlas.ai;

import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.model.AiAnnotations;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

/**
 * 文件型 provider：读取一份 AI 标注 JSON（离线 / mock / 人工审核后的标注文件），
 * 用于验证标注合并链路，也方便把任意外部 AI 产出的结果接进来。
 */
public class FileAnnotationProvider implements AnnotationProvider {

    private static final ObjectMapper JSON = new ObjectMapper();
    private final String file;

    public FileAnnotationProvider(String file) {
        this.file = file;
    }

    @Override
    public String id() {
        return "file";
    }

    @Override
    public AiAnnotations annotate(Path projectRoot, Map<String, Object> summary, AtlasConfig config) throws Exception {
        Path p = Path.of(file);
        if (!p.isAbsolute()) p = projectRoot.resolve(file).normalize();
        if (!Files.exists(p)) throw new java.io.IOException("AI 标注文件不存在: " + p);
        AiAnnotations ann = JSON.readValue(p.toFile(), AiAnnotations.class);
        if (ann == null) ann = new AiAnnotations();
        if (ann.provider == null || ann.provider.isBlank()) ann.provider = "file:" + p.getFileName();
        return ann;
    }
}
