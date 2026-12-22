package com.demo.order.mq;

import com.demo.order.app.OrderAppService;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

@Component
public class OrderPaidListener {

    private final OrderAppService orderAppService;

    public OrderPaidListener(OrderAppService orderAppService) {
        this.orderAppService = orderAppService;
    }

    @RabbitListener(queues = "order-paid")
    public void onMessage(String message) {
        orderAppService.handlePaid(message);
    }
}
