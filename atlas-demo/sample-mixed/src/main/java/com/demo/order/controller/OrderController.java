package com.demo.order.controller;

import com.demo.order.app.OrderAppService;
import com.demo.order.model.Order;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/orders")
public class OrderController {

    private final OrderAppService orderAppService;

    public OrderController(OrderAppService orderAppService) {
        this.orderAppService = orderAppService;
    }

    @PostMapping("/create")
    @Operation(summary = "创建订单")
    public String create(@RequestBody Order order) {
        return orderAppService.createOrder(order);
    }

    @PostMapping("/createV2")
    @Operation(summary = "创建订单（重试入口）")
    public String createV2(@RequestBody Order order) {
        return orderAppService.createOrder(order);
    }

    @GetMapping("/{id}")
    public Order get(@PathVariable Long id) {
        return orderAppService.getOrder(id);
    }
}
