package com.atlas.contract;

import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.RawEdge;

import java.util.ArrayList;
import java.util.List;

public class FlowDetailDto {
    public Flow flow;
    public List<CodeEntity> entities = new ArrayList<>();
    public List<Component> components = new ArrayList<>();
    public List<RawEdge> edges = new ArrayList<>();
}
