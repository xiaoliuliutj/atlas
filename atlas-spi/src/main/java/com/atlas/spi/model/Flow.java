package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.List;

public class Flow {
    public String id;
    public String name;
    public String kind;
    public String trigger;
    public String service;
    public String domain;
    public String readWrite;
    public List<String> entryIds = new ArrayList<>();
    public List<String> businessNodes = new ArrayList<>();
    public List<String> collapsedComponents = new ArrayList<>();
    public List<String> nodeIds = new ArrayList<>();
    public List<String> aliases = new ArrayList<>();
    public List<String> subflows = new ArrayList<>();
    public String source = "auto";
    public double confidence = 0.8;
    public List<Evidence> evidence = new ArrayList<>();
}
