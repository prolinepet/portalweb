USING Progress.Json.ObjectModel.JsonArray.
USING Progress.Json.ObjectModel.JsonDataType.
USING Progress.Json.ObjectModel.JsonObject.
USING Progress.Json.ObjectModel.ObjectModelParser.
USING Progress.Lang.AppError.

DEFINE INPUT  PARAMETER pParam  AS LONGCHAR NO-UNDO.
DEFINE OUTPUT PARAMETER pResult AS LONGCHAR NO-UNDO.

DEFINE TEMP-TABLE ordersPortal NO-UNDO SERIALIZE-NAME "order":U
    FIELD cod-canal-venda   AS INTEGER   INITIAL ?   SERIALIZE-NAME "salesChannel":U
    FIELD cod-cond-pag      AS INTEGER   INITIAL ?   SERIALIZE-NAME "paymentTermsErp":U
    FIELD cod-estabel       AS CHARACTER INITIAL ?   SERIALIZE-NAME "branchId":U
    FIELD id                AS INTEGER   INITIAL ?   SERIALIZE-NAME "id":U
    FIELD cod-ped-app       AS CHARACTER INITIAL ?   SERIALIZE-NAME "code":U
    FIELD customerDoc       AS CHARACTER INITIAL ?   SERIALIZE-NAME "customerDoc":U
    FIELD customerDocRemTri AS CHARACTER INITIAL ?   SERIALIZE-NAME "triangularCustomerDoc":U
    FIELD perc-descto       AS CHARACTER INITIAL "0" SERIALIZE-NAME "discountOrd":U
    FIELD valor-descto      AS CHARACTER INITIAL "0" SERIALIZE-NAME "valueDiscountOrd":U
    FIELD dt-entrega        AS DATE      INITIAL ?   SERIALIZE-NAME "deliveryDate":U
    FIELD observ            AS CHARACTER INITIAL ?   SERIALIZE-NAME "observ":U
    FIELD entityDoc         AS CHARACTER INITIAL ?   SERIALIZE-NAME "entityDoc":U.

DEFINE TEMP-TABLE orderitemsPortal NO-UNDO SERIALIZE-NAME "orderitem":U
    FIELD orderId                 AS INTEGER   INITIAL ? SERIALIZE-NAME "orderId":U
    FIELD it-codigo               AS CHARACTER INITIAL ? SERIALIZE-NAME "sku":U
    FIELD qt-un-fat               AS DECIMAL   INITIAL ? SERIALIZE-NAME "quantity":U
    FIELD diametro                AS INTEGER   INITIAL ? SERIALIZE-NAME "diameter":U
    FIELD gramatura               AS INTEGER   INITIAL ? SERIALIZE-NAME "grammage":U
    FIELD tubete                  AS INTEGER   INITIAL ? SERIALIZE-NAME "tube":U
    FIELD comprimento             AS INTEGER   INITIAL ? SERIALIZE-NAME "width":U
    FIELD largura                 AS INTEGER   INITIAL ? SERIALIZE-NAME "length":U
    FIELD pedido-cli              AS CHARACTER INITIAL ? SERIALIZE-NAME "clientOrderNumber":U
    FIELD pedido-cli-item         AS INTEGER   INITIAL ? SERIALIZE-NAME "clientOrderItemNumber":U
    FIELD resinaExterna            AS LOGICAL   INITIAL ? SERIALIZE-NAME "externalResin":U
    FIELD resinaInterna            AS LOGICAL   INITIAL ? SERIALIZE-NAME "internalResin":U
    FIELD dt-entrega               AS DATE      INITIAL ? SERIALIZE-NAME "deliveryDate":U
    FIELD nr-tabpre                AS CHARACTER INITIAL ? SERIALIZE-NAME "priceTableCode":U
    FIELD des-pct-desconto-inform  AS DECIMAL DECIMALS 8 INITIAL 0 SERIALIZE-NAME "discountPct":U
    FIELD val-desconto-inform      AS DECIMAL DECIMALS 2 INITIAL 0 SERIALIZE-NAME "discountValue":U
    FIELD vinco_01                 AS INTEGER   INITIAL ? SERIALIZE-NAME "crease1":U
    FIELD vinco_02                 AS INTEGER   INITIAL ? SERIALIZE-NAME "crease2":U
    FIELD vinco_03                 AS INTEGER   INITIAL ? SERIALIZE-NAME "crease3":U
    FIELD vinco_04                 AS INTEGER   INITIAL ? SERIALIZE-NAME "crease4":U
    FIELD vinco_05                 AS INTEGER   INITIAL ? SERIALIZE-NAME "crease5":U
    FIELD vinco_06                 AS INTEGER   INITIAL ? SERIALIZE-NAME "crease6":U
    FIELD vinco_07                 AS INTEGER   INITIAL ? SERIALIZE-NAME "crease7":U
    FIELD vinco_08                 AS INTEGER   INITIAL ? SERIALIZE-NAME "crease8":U
    FIELD nr-pedido                AS INTEGER
    FIELD nr-sequencia             AS INTEGER.

DEFINE TEMP-TABLE orderitemsCampPortal NO-UNDO SERIALIZE-NAME "orderitemcamp":U
    FIELD orderId      AS INTEGER   INITIAL ? SERIALIZE-NAME "orderId":U
    FIELD it-codigo    AS CHARACTER INITIAL ? SERIALIZE-NAME "sku":U
    FIELD qt-un-fat    AS DECIMAL   INITIAL ? SERIALIZE-NAME "quantity":U
    FIELD nr-tabpre    AS CHARACTER INITIAL ? SERIALIZE-NAME "priceTableCode":U
    FIELD nr-pedido    AS INTEGER
    FIELD nr-sequencia AS INTEGER.

DEFINE BUFFER bfapp-emitente    FOR mgcad.emitente.
DEFINE BUFFER bfapptri-emitente FOR mgcad.emitente.

DEFINE VARIABLE h-pdapi518   AS HANDLE            NO-UNDO.
DEFINE VARIABLE lOK          AS LOGICAL           NO-UNDO.
DEFINE VARIABLE myParser     AS ObjectModelParser NO-UNDO.
DEFINE VARIABLE oJsonEntity  AS JsonObject        NO-UNDO.
DEFINE VARIABLE oPayload     AS JsonObject        NO-UNDO.
DEFINE VARIABLE oOrder       AS JsonObject        NO-UNDO.
DEFINE VARIABLE oItem        AS JsonObject        NO-UNDO.
DEFINE VARIABLE aOrders      AS JsonArray         NO-UNDO.
DEFINE VARIABLE aItems       AS JsonArray         NO-UNDO.
DEFINE VARIABLE aItemsCamp   AS JsonArray         NO-UNDO.
DEFINE VARIABLE iItem        AS INTEGER           NO-UNDO.

DO ON ERROR UNDO, THROW:
    IF INDEX(pParam, "!UTF-8!") = 1 THEN
        pParam = SUBSTRING(pParam, 8).

    myParser = NEW ObjectModelParser().
    oJsonEntity = CAST(myParser:Parse(pParam), JsonObject).

    /* O integrador entrega "payload". O JSON HTTP do Portal usa "params". */
    IF oJsonEntity:Has("payload":U) THEN
        oPayload = oJsonEntity:GetJsonObject("payload":U).
    ELSE IF oJsonEntity:Has("params":U) THEN
        oPayload = oJsonEntity:GetJsonObject("params":U).
    ELSE
        UNDO, THROW NEW AppError("Envelope do pedido sem payload ou params.", 0).

    oOrder = oPayload:GetJsonObject("order":U).
    aItems = oPayload:GetJsonArray("orderitem":U).
    IF aItems:Length = 0 THEN
        UNDO, THROW NEW AppError("O pedido do Portal está sem itens.", 0).

    DO iItem = 1 TO aItems:Length:
        oItem = aItems:GetJsonObject(iItem).

        /* discountPct representa o desconto do próprio item. */
        RUN normalizaDecimal (INPUT oItem, INPUT "discountPct":U).
        RUN normalizaDecimal (INPUT oItem, INPUT "discountValue":U).
        RUN normalizaResina (INPUT oItem, INPUT "externalResin":U).
        RUN normalizaResina (INPUT oItem, INPUT "internalResin":U).

        IF oItem:Has("deliveryDate":U) THEN
            IF oItem:GetType("deliveryDate":U) = JsonDataType:String THEN
                IF TRIM(oItem:GetCharacter("deliveryDate":U)) = "" THEN
                    oItem:Remove("deliveryDate":U).
    END.

    aOrders = NEW JsonArray().
    aOrders:Add(oOrder).

    lOK = TEMP-TABLE ordersPortal:READ-JSON("JsonArray":U, aOrders, "EMPTY":U).
    IF lOK <> TRUE THEN
        UNDO, THROW NEW AppError("Falha ao carregar o cabeçalho do pedido.", 0).

    lOK = TEMP-TABLE orderitemsPortal:READ-JSON("JsonArray":U, aItems, "EMPTY":U).
    IF lOK <> TRUE THEN
        UNDO, THROW NEW AppError("Falha ao carregar os itens do pedido.", 0).

    EMPTY TEMP-TABLE orderitemsCampPortal.
    IF oPayload:Has("orderitemcamp":U) THEN DO:
        aItemsCamp = oPayload:GetJsonArray("orderitemcamp":U).
        IF aItemsCamp:Length > 0 THEN DO:
            lOK = TEMP-TABLE orderitemsCampPortal:READ-JSON("JsonArray":U, aItemsCamp, "EMPTY":U).
            IF lOK <> TRUE THEN
                UNDO, THROW NEW AppError("Falha ao carregar os itens da campanha.", 0).
        END.
    END.

    CATCH oErro AS Progress.Lang.Error:
        EMPTY TEMP-TABLE ordersPortal.
        EMPTY TEMP-TABLE orderitemsPortal.
        EMPTY TEMP-TABLE orderitemsCampPortal.
        UNDO, THROW oErro.
    END CATCH.
END.

/* Continue aqui o fluxo da PDAPI518 e a montagem de pResult.
   Aplique ordersPortal.perc-descto como percentual no cabeçalho.
   valueDiscountOrd é mantido no contrato e chega zerado no Portal atual.
   Processe orderitemsCampPortal como bonificação tipo 2, condição 0,
   usando o nr-tabpre de cada item. Confirme o envio apenas se a venda
   e a bonificação forem processadas com sucesso. */

PROCEDURE normalizaDecimal:
    DEFINE INPUT PARAMETER poItem AS JsonObject NO-UNDO.
    DEFINE INPUT PARAMETER pcCampo AS CHARACTER NO-UNDO.

    DEFINE VARIABLE cValor AS CHARACTER NO-UNDO.
    DEFINE VARIABLE dValor AS DECIMAL   NO-UNDO.

    DO ON ERROR UNDO, THROW:
        IF NOT poItem:Has(pcCampo) THEN
            RETURN.
        IF poItem:GetType(pcCampo) <> JsonDataType:String THEN
            RETURN.

        cValor = TRIM(poItem:GetCharacter(pcCampo)).
        IF cValor = "" THEN
            dValor = 0.
        ELSE
            /* O Portal usa ponto decimal e envia o valor sem separador de milhar. */
            dValor = DECIMAL(REPLACE(cValor, ".", SESSION:NUMERIC-DECIMAL-POINT)).

        poItem:Remove(pcCampo).
        poItem:Add(pcCampo, dValor).
    END.
END PROCEDURE.

PROCEDURE normalizaResina:
    DEFINE INPUT PARAMETER poItem AS JsonObject NO-UNDO.
    DEFINE INPUT PARAMETER pcCampo AS CHARACTER NO-UNDO.

    DEFINE VARIABLE cValor AS CHARACTER NO-UNDO.
    DEFINE VARIABLE lValor AS LOGICAL   NO-UNDO.

    DO ON ERROR UNDO, THROW:
        IF NOT poItem:Has(pcCampo) THEN
            RETURN.
        IF poItem:GetType(pcCampo) <> JsonDataType:String THEN
            RETURN.

        cValor = CAPS(TRIM(poItem:GetCharacter(pcCampo))).
        CASE cValor:
            WHEN "S" THEN lValor = TRUE.
            WHEN "N" THEN lValor = FALSE.
            OTHERWISE UNDO, THROW NEW AppError("Valor de resina inválido em " + pcCampo + ".", 0).
        END CASE.

        poItem:Remove(pcCampo).
        poItem:Add(pcCampo, lValor).
    END.
END PROCEDURE.
