package com.atlas.contract;

import com.atlas.spi.model.LanguageStat;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class OverviewDto {
    public String project;
    public String generatedAt;
    public List<String> services = new ArrayList<>();
    public List<LanguageStat> languages = new ArrayList<>();
    public int entities;
    public int flows;
    public int components;
    public int resources;
    public Map<String, Integer> componentsByKind = new LinkedHashMap<>();
    public Map<String, Integer> flowsByDomain = new LinkedHashMap<>();
    public Map<String, Integer> flowsByKind = new LinkedHashMap<>();
}
