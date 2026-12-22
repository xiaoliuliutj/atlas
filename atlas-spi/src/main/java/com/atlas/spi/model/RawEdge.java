package com.atlas.spi.model;

public class RawEdge {
    public String from;
    public String to;
    public String kind;
    public String evidenceFile;
    public int evidenceLine;
    public String rule;
    public double confidence;
    public boolean collapsed;

    public RawEdge() {
    }

    public RawEdge(String from, String to, String kind, double confidence) {
        this.from = from;
        this.to = to;
        this.kind = kind;
        this.confidence = confidence;
    }
}
