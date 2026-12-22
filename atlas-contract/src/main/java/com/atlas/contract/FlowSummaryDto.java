package com.atlas.contract;

import java.util.ArrayList;
import java.util.List;

public class FlowSummaryDto {
    public String id;
    public String name;
    public String kind;
    public String trigger;
    public String service;
    public String domain;
    public String readWrite;
    public List<String> aliases = new ArrayList<>();
    public List<String> subflows = new ArrayList<>();
    public int businessNodeCount;
    public int collapsedComponentCount;
    public double confidence;
    public String source;
}
