package com.atlas.contract;

import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;

import java.util.ArrayList;
import java.util.List;

public class NodeDetailDto {
    public String id;
    public String type; // entity | component
    public CodeEntity entity;
    public Component component;
    public List<String> flowIds = new ArrayList<>();
    public List<FlowSummaryDto> flows = new ArrayList<>();
}
