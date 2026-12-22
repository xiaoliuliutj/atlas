package com.demo.order.app;

import com.demo.order.domain.OrderDomainService;
import com.demo.order.infra.InventoryClient;
import com.demo.order.infra.OrderMapper;
import com.demo.order.model.Order;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Service;

@Service
public class OrderAppService {

    private final OrderDomainService orderDomainService;
    private final InventoryClient inventoryClient;
    private final OrderMapper orderMapper;
    private final RabbitTemplate rabbitTemplate;

    public OrderAppService(OrderDomainService orderDomainService,
                           InventoryClient inventoryClient,
                           OrderMapper orderMapper,
                           RabbitTemplate rabbitTemplate) {
        this.orderDomainService = orderDomainService;
        this.inventoryClient = inventoryClient;
        this.orderMapper = orderMapper;
        this.rabbitTemplate = rabbitTemplate;
    }

    public String createOrder(Order order) {
        orderDomainService.validate(order);
        inventoryClient.lockStock(order.getId());
        orderMapper.insert(order);
        rabbitTemplate.convertAndSend("order-created", order.getId());
        return "ok";
    }

    public Order getOrder(Long id) {
        return orderMapper.selectById(id);
    }

    public void handlePaid(String message) {
        orderMapper.markPaid(message);
    }
}
