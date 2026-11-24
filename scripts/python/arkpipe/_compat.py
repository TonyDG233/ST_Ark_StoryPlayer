"""pydantic v1/v2 兼容层。

项目声明 ``pydantic>=2``，但部分本机/CI 环境仍停留在 1.10.x。业务模型只继承
这里的基类，把 ``model_config`` / ``model_validate`` / ``model_dump`` 的版本差异
收敛到一处；v1 下以 ``Config.extra`` 与 ``parse_obj`` / ``dict`` 等价实现。
"""

from __future__ import annotations

from typing import Annotated, Any

import json

import pydantic

PYDANTIC_V2 = pydantic.VERSION.split(".", 1)[0] == "2"

if PYDANTIC_V2:
    from pydantic import Field

    NonEmptyStr = Annotated[str, Field(min_length=1)]
    NonNegInt = Annotated[int, Field(ge=0)]
    PositiveInt = Annotated[int, Field(gt=0)]
    PositiveIntGE1 = Annotated[int, Field(ge=1)]
    UnitFloat = Annotated[float, Field(ge=0, le=1)]
    NonNegFloat = Annotated[float, Field(ge=0)]
    TitleText = Annotated[str, Field(min_length=1, max_length=200)]
    AppearanceText = Annotated[str, Field(max_length=120)]
    NotesText = Annotated[str, Field(max_length=200)]
else:
    # v1 的 Field 约束在 ``X | None`` 联合里会丢失，改用 con* 约束类型。
    NonEmptyStr = pydantic.constr(min_length=1)
    NonNegInt = pydantic.conint(ge=0)
    PositiveInt = pydantic.conint(gt=0)
    PositiveIntGE1 = pydantic.conint(ge=1)
    UnitFloat = pydantic.confloat(ge=0, le=1)
    NonNegFloat = pydantic.confloat(ge=0)
    TitleText = pydantic.constr(min_length=1, max_length=200)
    AppearanceText = pydantic.constr(max_length=120)
    NotesText = pydantic.constr(max_length=200)


class ForbidExtraModel(pydantic.BaseModel):
    """拒绝多余字段的模型基类。"""

    if PYDANTIC_V2:
        model_config = pydantic.ConfigDict(extra="forbid")
    else:

        class Config:
            extra = "forbid"

        @classmethod
        def model_validate(cls, obj: Any, **kwargs: Any) -> ForbidExtraModel:
            return cls.parse_obj(obj)

        def model_dump(
            self,
            *,
            mode: str | None = None,
            exclude_none: bool = False,
            **kwargs: Any,
        ) -> dict[str, Any]:
            if mode == "json":
                return json.loads(self.json(exclude_none=exclude_none, **kwargs))
            return self.dict(exclude_none=exclude_none, **kwargs)


class StrictModel(ForbidExtraModel):
    """v2 追加全局 strict；v1 无等价物，保留字段约束与 extra=forbid。"""

    if PYDANTIC_V2:
        model_config = pydantic.ConfigDict(extra="forbid", strict=True)


def model_validate(
    model: type[pydantic.BaseModel], obj: Any, **kwargs: Any
) -> pydantic.BaseModel:
    """跨版本校验入口，供不继承本模块基类的调用点使用。"""

    if PYDANTIC_V2:
        return model.model_validate(obj, **kwargs)
    return model.parse_obj(obj)


def model_dump(
    model: pydantic.BaseModel,
    *,
    mode: str | None = None,
    exclude_none: bool = False,
    **kwargs: Any,
) -> dict[str, Any]:
    """跨版本序列化入口，``mode="json"`` 与 v2 语义对齐。"""

    if PYDANTIC_V2:
        if mode is None:
            return model.model_dump(exclude_none=exclude_none, **kwargs)
        return model.model_dump(mode=mode, exclude_none=exclude_none, **kwargs)
    if mode == "json":
        return json.loads(model.json(exclude_none=exclude_none, **kwargs))
    return model.dict(exclude_none=exclude_none, **kwargs)
