package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.List;

public class Resource {
    public String id;
    public String kind;
    public String name;
    public String service;
    public List<String> operations = new ArrayList<>();
    public List<Evidence> evidence = new ArrayList<>();
}
