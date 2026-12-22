package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.List;

public class FrameworkResult {
    public List<Component> components = new ArrayList<>();
    public List<Resource> resources = new ArrayList<>();
    public List<String> entryComponentIds = new ArrayList<>();
    public List<RawEdge> extraEdges = new ArrayList<>();
}
