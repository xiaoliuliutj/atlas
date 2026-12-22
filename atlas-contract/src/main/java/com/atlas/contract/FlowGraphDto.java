package com.atlas.contract;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

public class FlowGraphDto {
    public List<String> flowIds = new ArrayList<>();
    public List<NodeLite> nodes = new ArrayList<>();
    public List<EdgeLite> edges = new ArrayList<>();
    public List<String> sharedNodeIds = new ArrayList<>();

    public static class NodeLite {
        public String id;
        public String type;      // entity | component
        public String name;      // short name (compact mode)
        public String fullName;
        public String kind;
        public String layer;
        public String role;
        public String service;
        public String location;
        public List<String> flowIds = new ArrayList<>();
        public boolean shared;
        public boolean folded;
        public Map<String, Object> attributes;
    }

    public static class EdgeLite {
        public String from;
        public String to;
        public String kind;
        public boolean collapsed;
        public double confidence;
    }
}
