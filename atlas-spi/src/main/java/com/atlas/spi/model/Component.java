package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class Component {
    public String id;
    public String kind;
    public String framework;
    public String name;
    public String service;
    public Map<String, Object> attributes = new LinkedHashMap<>();
    public List<String> implRefs = new ArrayList<>();
    public List<Evidence> evidence = new ArrayList<>();
    public String location;
    public double confidence;
}
