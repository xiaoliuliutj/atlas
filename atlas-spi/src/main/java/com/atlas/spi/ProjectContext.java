package com.atlas.spi;

import com.atlas.spi.config.AtlasConfig;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

public class ProjectContext {
    public Path root;
    public Path atlasDir;
    public AtlasConfig config = new AtlasConfig();
    public List<Path> files = new ArrayList<>();

    public String relative(Path p) {
        try {
            return root.relativize(p).toString().replace('\\', '/');
        } catch (Exception e) {
            return p.toString().replace('\\', '/');
        }
    }
}
