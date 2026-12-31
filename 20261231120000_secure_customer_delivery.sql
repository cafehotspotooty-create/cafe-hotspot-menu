-- Café Hotspot: secure arbitrary-address delivery orders.
-- Apply only after deploying the matching Cloudflare Pages Functions and setting secrets.
-- Delivery submissions are accepted only from the Cloudflare service-role endpoint.

CREATE OR REPLACE FUNCTION public.submit_cafe_order(p_customer_name text, p_customer_phone text, p_items jsonb, p_total_amount numeric, p_order_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_order_type text;
    v_phone text;
    v_business_date date;
    v_bill_id uuid;
    v_bill_no text;
    v_bill_seq integer;
    v_batch_no integer;
    v_bill_count integer;
    v_order_id uuid;
    v_order_no text;

    v_cottage text;
    v_round_trip_km numeric;
    v_one_way_km numeric;
    v_delivery_fee numeric := 0;
    v_staff_incentive numeric := 0;
    v_petrol_expense numeric := 0;
    v_maintenance_expense numeric := 0;
    v_cafe_balance numeric := 0;
    v_subtotal numeric := 0;
    v_gst numeric := 0;
    v_expected_total numeric;
    v_clean_items jsonb;
BEGIN
    -- Basic validation
    IF NULLIF(trim(p_customer_name), '') IS NULL THEN
        RAISE EXCEPTION 'Customer name is required';
    END IF;

    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'object' THEN
        RAISE EXCEPTION 'Valid order items are required';
    END IF;

    IF p_total_amount IS NULL OR p_total_amount < 0 THEN
        RAISE EXCEPTION 'Invalid order amount';
    END IF;

    v_order_type := CASE lower(trim(p_order_type))
        WHEN 'dinein' THEN 'dine_in'
        WHEN 'dine_in' THEN 'dine_in'
        WHEN 'delivery' THEN 'delivery'
        WHEN 'pickup' THEN 'pickup'
        ELSE NULL
    END;

    IF v_order_type IS NULL THEN
        RAISE EXCEPTION 'Unsupported order type';
    END IF;
	
	    -- Owner-controlled Dine-in Only Mode
    IF COALESCE(
        (
            SELECT s.dine_in_only
            FROM public.cafe_order_settings AS s
            WHERE s.id = 1
        ),
        false
    ) AND v_order_type <> 'dine_in' THEN
        RETURN jsonb_build_object(
            'success', false,
            'status', 'closed',
            'message', 'Currently accepting dine-in orders only.'
        );
    END IF;
	
    v_phone := regexp_replace(
        coalesce(p_customer_phone, ''),
        '[^0-9]',
        '',
        'g'
    );

    IF v_order_type = 'dine_in' AND v_phone = '' THEN
        RAISE EXCEPTION 'Phone number is required for dine-in clubbing';
    END IF;

    -- Read subtotal and GST supplied by checkout
    BEGIN
        v_subtotal := coalesce((p_items->>'subtotal')::numeric, 0);
        v_gst := coalesce((p_items->>'gst')::numeric, 0);
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Invalid subtotal or GST';
    END;

    IF v_subtotal < 0 OR v_gst < 0 THEN
        RAISE EXCEPTION 'Invalid subtotal or GST';
    END IF;

    -- New arbitrary-address delivery is accepted only from the signed-quote Cloudflare endpoint.
    -- Existing main-branch customers can continue using approved cottage destinations during testing.
    IF v_order_type = 'delivery' THEN
        IF COALESCE(auth.role(), '') = 'service_role' THEN
            IF NULLIF(trim(p_items->>'delivery_address'), '') IS NULL THEN
                RAISE EXCEPTION 'Full delivery address is required';
            END IF;
            IF NULLIF(trim(p_items->>'google_maps_url'), '') IS NULL THEN
                RAISE EXCEPTION 'Google Maps location pin is required';
            END IF;
            IF NULLIF(trim(p_items->>'delivery_latitude'), '') IS NULL
               OR NULLIF(trim(p_items->>'delivery_longitude'), '') IS NULL THEN
                RAISE EXCEPTION 'Delivery coordinates are required';
            END IF;

            BEGIN
                v_one_way_km := (p_items->>'delivery_one_way_km')::numeric;
            EXCEPTION WHEN OTHERS THEN
                RAISE EXCEPTION 'Invalid verified delivery distance';
            END;
            IF v_one_way_km IS NULL OR v_one_way_km <= 0 OR v_one_way_km > 10 THEN
                RAISE EXCEPTION 'Delivery beyond 10 km requires a separate quote';
            END IF;
            v_round_trip_km := v_one_way_km * 2;
        ELSE
            -- Backward-compatible path for the currently live approved-cottage flow.
            v_cottage := NULLIF(trim(p_items->>'cottage'), '');
            IF v_cottage IS NULL THEN
                RAISE EXCEPTION 'Delivery destination is required';
            END IF;
            IF NULLIF(trim(p_items->>'room'), '') IS NULL THEN
                RAISE EXCEPTION 'Room number is required';
            END IF;
            IF NULLIF(trim(p_items->>'instructions'), '') IS NULL THEN
                RAISE EXCEPTION 'Delivery instructions are required';
            END IF;
            SELECT d.round_trip_km
            INTO v_round_trip_km
            FROM public.delivery_destinations d
            WHERE lower(d.name) = lower(v_cottage)
              AND d.active = true
            LIMIT 1;
            IF v_round_trip_km IS NULL THEN
                RAISE EXCEPTION 'This delivery destination is not currently supported';
            END IF;
            v_one_way_km := v_round_trip_km / 2;
        END IF;

        -- Customer delivery fee slabs based on one-way distance
        v_delivery_fee := CASE
            WHEN v_one_way_km <= 1 THEN 30
            WHEN v_one_way_km <= 2 THEN 50
            WHEN v_one_way_km <= 3 THEN 70
            WHEN v_one_way_km <= 4 THEN 90
            WHEN v_one_way_km <= 5 THEN 110
            WHEN v_one_way_km <= 6 THEN 120
            WHEN v_one_way_km <= 8 THEN 140
            WHEN v_one_way_km <= 10 THEN 160
            ELSE NULL
        END;

        IF v_delivery_fee IS NULL THEN
            RAISE EXCEPTION 'Delivery beyond 10 km requires a separate quote';
        END IF;

        -- Staff incentive: ₹6 per round-trip km, capped at ₹50
        v_staff_incentive :=
            round(least(v_round_trip_km * 6, 50), 2);

        -- Petrol: ₹108 per litre, 30 km per litre
        v_petrol_expense :=
            round(v_round_trip_km * 108 / 30, 2);

        -- Maintenance: ₹1.50 per round-trip km
        v_maintenance_expense :=
            round(v_round_trip_km * 1.50, 2);

        -- Delivery contribution after direct expenses
        v_cafe_balance :=
            round(
                v_delivery_fee
                - v_staff_incentive
                - v_petrol_expense
                - v_maintenance_expense,
                2
            );
    END IF;

    -- Validate the customer total against server-calculated delivery fee
    v_expected_total := round(v_subtotal + v_gst) + v_delivery_fee;

    IF abs(p_total_amount - v_expected_total) > 0.01 THEN
        RAISE EXCEPTION
            'Order total mismatch. Please refresh your cart and try again.';
    END IF;

    -- Remove financial and client-supplied delivery calculation fields
    v_clean_items := p_items
        - 'delivery_fee'
        - 'operatingCost'
        - 'managerIncentive'
        - 'oneWayKm'
        - 'roundTripKm'
        - 'delivery_round_trip_km';

    IF v_order_type = 'delivery' THEN
        -- Staff may see their incentive; customer delivery fee and expense breakdown stay private.
        v_clean_items := v_clean_items || jsonb_build_object('staff_incentive', v_staff_incentive);
    END IF;

    -- Existing bill-clubbing workflow
    v_business_date := (now() AT TIME ZONE 'Asia/Kolkata')::date;

    IF v_order_type = 'dine_in' THEN
        PERFORM pg_advisory_xact_lock(
            hashtextextended(v_phone || ':' || v_business_date::text, 0)
        );

        SELECT count(*)
        INTO v_bill_count
        FROM public.order_bills b
        WHERE b.customer_phone = v_phone
          AND b.business_date = v_business_date
          AND b.bill_status = 'open'
          AND b.payment_status IN ('unpaid', 'partially_paid');

        IF v_bill_count > 1 THEN
            RETURN jsonb_build_object(
                'success', false,
                'status', 'ambiguous',
                'message',
                'Multiple open bills exist for this phone number. Staff selection is required.'
            );
        END IF;

        IF v_bill_count = 1 THEN
            SELECT b.id, b.bill_no
            INTO v_bill_id, v_bill_no
            FROM public.order_bills b
            WHERE b.customer_phone = v_phone
              AND b.business_date = v_business_date
              AND b.bill_status = 'open'
              AND b.payment_status IN ('unpaid', 'partially_paid');
        END IF;
    END IF;

    -- Existing bill creation and numbering
    IF v_bill_id IS NULL THEN
        INSERT INTO public.daily_bill_counters AS c (bill_date, last_no)
        VALUES (v_business_date, 1)
        ON CONFLICT (bill_date)
        DO UPDATE SET last_no = c.last_no + 1
        RETURNING last_no INTO v_bill_seq;

        v_bill_no :=
            'BILL-' ||
            to_char(v_business_date, 'YYYYMMDD') ||
            '-' ||
            lpad(v_bill_seq::text, 3, '0');

        INSERT INTO public.order_bills (
            bill_no,
            customer_name,
            customer_phone,
            business_date,
            bill_status,
            payment_status,
            total_amount,
            amount_paid
        )
        VALUES (
            v_bill_no,
            trim(p_customer_name),
            CASE WHEN v_phone = '' THEN NULL ELSE v_phone END,
            v_business_date,
            'open',
            'unpaid',
            0,
            0
        )
        RETURNING id INTO v_bill_id;

        v_batch_no := 1;
    ELSE
        SELECT coalesce(max(o.batch_no), 0) + 1
        INTO v_batch_no
        FROM public.customer_orders o
        WHERE o.bill_id = v_bill_id;
    END IF;

    -- Insert order. Existing BEFORE INSERT order-number trigger remains active.
    INSERT INTO public.customer_orders (
        customer_name,
        customer_phone,
        items,
        total_amount,
        order_status,
        order_type,
        bill_id,
        batch_no
    )
    VALUES (
        trim(p_customer_name),
        CASE WHEN v_phone = '' THEN NULL ELSE v_phone END,
        v_clean_items,
        p_total_amount,
        'pending',
        v_order_type,
        v_bill_id,
        v_batch_no
    )
    RETURNING id, order_no
    INTO v_order_id, v_order_no;

    -- Save operational delivery information
    IF v_order_type = 'delivery' THEN
        INSERT INTO public.delivery_operations (
            order_id,
            one_way_km,
            round_trip_km,
            staff_incentive
        )
        VALUES (
            v_order_id,
            v_one_way_km,
            v_round_trip_km,
            v_staff_incentive
        );

        -- Save financial information separately for owner-only access
        INSERT INTO public.delivery_finance (
            order_id,
            customer_delivery_fee,
            petrol_expense,
            maintenance_expense,
            cafe_balance
        )
        VALUES (
            v_order_id,
            v_delivery_fee,
            v_petrol_expense,
            v_maintenance_expense,
            v_cafe_balance
        );
    END IF;

    -- Preserve parent bill total update
    UPDATE public.order_bills
    SET total_amount = total_amount + p_total_amount
    WHERE id = v_bill_id;

    RETURN jsonb_build_object(
        'success', true,
        'status', 'created',
        'order_id', v_order_id,
        'order_no', v_order_no,
        'bill_id', v_bill_id,
        'bill_no', v_bill_no,
        'batch_no', v_batch_no,
        'order_type', v_order_type
    );
END;
$function$;

-- Keep the existing browser-facing RPC for dine-in and pickup, but delivery is
-- blocked inside the function unless the caller is the service role.
