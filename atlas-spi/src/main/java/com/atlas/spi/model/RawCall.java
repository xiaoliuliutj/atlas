package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.List;

public class RawCall {
    public String fromMethodId;
    public String scope;
    public String name;
    public List<String> args = new ArrayList<>();
    public String location;
    public String service;
}
