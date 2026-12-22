package com.demo.order.infra;

import org.springframework.cloud.openfeign.FeignClient;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;

@FeignClient(name = "inventory-service", path = "/api/stock")
public interface InventoryClient {

    @PostMapping("/lock")
    Boolean lockStock(@RequestParam("id") Long id);
}
