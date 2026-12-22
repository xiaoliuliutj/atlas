package com.atlas.spi.config;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class Overrides {
    public int version = 0;
    public Map<String, String> layers = new LinkedHashMap<>();
    public FlowsOverride flows = new FlowsOverride();
    public List<String> hide = new ArrayList<>();

    public static class FlowsOverride {
        public Map<String, String> rename = new LinkedHashMap<>();
        public List<List<String>> merge = new ArrayList<>();
        public List<String> hide = new ArrayList<>();
    }
}
