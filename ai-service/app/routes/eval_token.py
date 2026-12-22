from typing import Literal

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

from app.backend_client.errors import BackendTimeoutError, BackendUnavailableError

router = APIRouter()
SUPPORTED_CITIES = {"Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"}
SUPPORTED_ALLERGENS = {"gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"}
ALLERGEN_ALIASES = {"peanuts": "peanut", "tree nuts": "tree_nut", "treenut": "tree_nut"}


class EvalTokenRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    diet: Literal["veg", "jain", "eggetarian", "nonveg"]
    allergens: list[str] = Field(default_factory=list)
    city: str
    budget: StrictInt | None = Field(default=None, ge=1, le=100000)

    @field_validator("city")
    @classmethod
    def valid_city(cls, value: str) -> str:
        if value not in SUPPORTED_CITIES:
            raise ValueError("city is unsupported")
        return value

    @field_validator("allergens")
    @classmethod
    def valid_allergens(cls, values: list[str]) -> list[str]:
        normalized = [ALLERGEN_ALIASES.get(value.strip().lower(), value.strip().lower()) for value in values]
        if any(value not in SUPPORTED_ALLERGENS for value in normalized):
            raise ValueError("allergen is unsupported")
        if len(set(normalized)) != len(normalized):
            raise ValueError("allergens must not contain duplicates")
        return values


@router.post("/api/eval/token")
async def create_eval_token(profile: EvalTokenRequest, request: Request) -> JSONResponse:
    client = request.app.state.backend_api_client
    try:
        response: httpx.Response = await client.create_eval_token(
            profile.model_dump(exclude_unset=True)
        )
    except BackendTimeoutError:
        return JSONResponse(
            status_code=504,
            content={"error": {"code": "BACKEND_TIMEOUT", "message": "The evaluation service timed out."}},
        )
    except BackendUnavailableError:
        return JSONResponse(
            status_code=503,
            content={"error": {"code": "BACKEND_UNAVAILABLE", "message": "The evaluation service is unavailable."}},
        )

    try:
        payload = response.json()
    except ValueError:
        return JSONResponse(
            status_code=502,
            content={"error": {"code": "INVALID_BACKEND_RESPONSE", "message": "The evaluation service returned invalid JSON."}},
        )
    if not isinstance(payload, dict):
        return JSONResponse(
            status_code=502,
            content={"error": {"code": "INVALID_BACKEND_RESPONSE", "message": "The evaluation service returned an invalid response."}},
        )
    if response.is_success:
        if set(payload) != {"token"} or not isinstance(payload.get("token"), str) or not payload["token"]:
            return JSONResponse(
                status_code=502,
                content={"error": {"code": "INVALID_BACKEND_RESPONSE", "message": "The evaluation service returned an invalid token response."}},
            )
    return JSONResponse(status_code=response.status_code, content=payload)
